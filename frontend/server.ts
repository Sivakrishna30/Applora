import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const getDirname = () => {
  if (typeof __dirname !== 'undefined') {
    return __dirname;
  }
  if (typeof import.meta !== 'undefined' && import.meta.url) {
    try {
      return path.dirname(fileURLToPath(import.meta.url));
    } catch {
      return process.cwd();
    }
  }
  return process.cwd();
};

const currentDir = getDirname();

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: '20mb' }));

  // Shared Gemini AI Client Initialization (Server-side ONLY)
  const getAiClient = () => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.warn('GEMINI_API_KEY not found in environment variables.');
    }
    return new GoogleGenAI({
      apiKey: apiKey || '',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  };

  // --- API ROUTE 1: OCR Bill / Invoice Scanner ---
  app.post('/api/scan-bill', async (req, res) => {
    try {
      const { imageBase64, textContent, mimeType = 'image/jpeg' } = req.body;
      const ai = getAiClient();

      let parts: any[] = [];

      if (imageBase64) {
        // Remove data URL prefix if present
        const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
        parts.push({
          inlineData: {
            data: cleanBase64,
            mimeType: mimeType,
          },
        });
      }

      const promptText = `
You are Applora AI's Document & Bill OCR Scanner.
Analyze the provided home appliance purchase receipt, invoice, or warranty card text/image.
Extract structured metadata about the home appliance. Return JSON following the schema precisely:
- brand: (string, e.g. Samsung, LG, IFB, Kent, Whirlpool)
- modelNumber: (string)
- serialNumber: (string)
- purchaseDate: (string in YYYY-MM-DD format, estimate if only year/month visible)
- purchasePrice: (number, currency unit converted to standard number)
- dealerName: (string)
- category: (one of: 'AC / HVAC', 'Refrigerator', 'Washing Machine', 'RO / Water Purifier', 'Microwave & Oven', 'Water Heater / Geyser', 'TV & Entertainment', 'Inverter & Battery', 'Mixer & Kitchen', 'Other')
- warrantyDurationMonths: (number of months warranty e.g., 12, 24, 36, 120)
- summaryTerms: (short string summary of coverage e.g. "1 Year Comprehensive + 10 Years Compressor Warranty")
- confidenceScore: (number between 0 and 100)

Text context provided: ${textContent || 'Analyze the attached invoice image.'}
      `;

      parts.push({ text: promptText });

      const response = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              brand: { type: Type.STRING },
              modelNumber: { type: Type.STRING },
              serialNumber: { type: Type.STRING },
              purchaseDate: { type: Type.STRING },
              purchasePrice: { type: Type.NUMBER },
              dealerName: { type: Type.STRING },
              category: { type: Type.STRING },
              warrantyDurationMonths: { type: Type.NUMBER },
              summaryTerms: { type: Type.STRING },
              confidenceScore: { type: Type.NUMBER },
            },
            required: ['brand', 'modelNumber', 'purchaseDate', 'purchasePrice', 'category', 'warrantyDurationMonths'],
          },
        },
      });

      const extractedText = response.text || '{}';
      const parsedData = JSON.parse(extractedText);
      res.json({ success: true, data: parsedData });
    } catch (error: any) {
      console.error('Error in /api/scan-bill:', error);
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to scan bill using Gemini AI',
      });
    }
  });

  // --- API ROUTE 2: Applora AI Diagnostic Chat Companion ---
  app.post('/api/ai-chat', async (req, res) => {
    try {
      const { userMessage, applianceContext, chatHistory = [] } = req.body;
      const ai = getAiClient();

      const systemInstruction = `
You are Applora AI, the intelligent companion for home appliances.
Your goal is to help homeowners diagnose appliance issues, answer warranty questions, troubleshoot faults, recommend maintenance, and advise on repair vs replacement.

Be clear, practical, empathetic, and organized with bullet points or step-by-step guidance.

Appliance context (if specified by user):
${applianceContext ? JSON.stringify(applianceContext, null, 2) : 'No specific appliance attached, answering general query.'}

Always structure your responses nicely with:
1. Quick Diagnosis / Assessment
2. Safe DIY Troubleshooting steps
3. Warranty & Cost Recommendation
4. Next Action Suggestion (e.g., Raise Complaint to Brand, Book Technician, Replace Filter)
      `;

      const promptMessages = [
        ...chatHistory.map((m: any) => `${m.sender === 'user' ? 'User' : 'Applora AI'}: ${m.text}`),
        `User: ${userMessage}`,
      ].join('\n\n');

      const response = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: promptMessages,
        config: {
          systemInstruction,
        },
      });

      res.json({
        success: true,
        reply: response.text || "I've analyzed your request. Please check the diagnostic suggestions above.",
      });
    } catch (error: any) {
      console.error('Error in /api/ai-chat:', error);
      res.status(500).json({
        success: false,
        reply: 'Applora AI is currently analyzing off-grid. Please retry or check your appliance manual.',
      });
    }
  });

  // --- API ROUTE 3: AI Warranty Intelligence Explanation ---
  app.post('/api/ai-warranty-explain', async (req, res) => {
    try {
      const { applianceName, brand, modelNumber, warrantyTerms, purchaseDate } = req.body;
      const ai = getAiClient();

      const prompt = `
Simplify these complex warranty terms for a ${brand} ${applianceName} (Model: ${modelNumber}, Purchased: ${purchaseDate}):
Warranty Terms: "${warrantyTerms}"

Explain in simple, human language:
1. What is Covered (e.g. Compressor, PCB, Motor, Motor bearing)
2. What is NOT Covered (e.g. Labor after Year 1, Plastic body, External damage, Gas leakage)
3. Actionable advice (e.g. "Free annual service valid till next month", "Keep original bill safe")
      `;

      const response = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              coveredParts: { type: Type.ARRAY, items: { type: Type.STRING } },
              excludedParts: { type: Type.ARRAY, items: { type: Type.STRING } },
              warrantyStatusText: { type: Type.STRING },
              actionTip: { type: Type.STRING },
            },
          },
        },
      });

      res.json({ success: true, data: JSON.parse(response.text || '{}') });
    } catch (error: any) {
      console.error('Error in /api/ai-warranty-explain:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // --- API ROUTE 4: AI Repair vs Replace Decision Engine ---
  app.post('/api/ai-repair-advisor', async (req, res) => {
    try {
      const { applianceName, brand, ageYears, originalCost, estimatedRepairCost, faultDescription } = req.body;
      const ai = getAiClient();

      const prompt = `
Evaluate whether the user should REPAIR, REPLACE, or SELL this home appliance:
- Appliance: ${brand} ${applianceName}
- Age: ${ageYears} years old
- Original Purchase Price: $${originalCost}
- Estimated Repair Cost: $${estimatedRepairCost}
- Reported Fault: "${faultDescription}"

Use industry rules of thumb (e.g., 50% repair cost rule, expected appliance lifespan, energy efficiency improvements in newer models).
Provide a clear verdict: 'Repair', 'Replace', or 'Sell As-Is'. Give 3 logical reasons and financial calculation.
      `;

      const response = await ai.models.generateContent({
        model: 'gemini-3.6-flash',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              recommendation: { type: Type.STRING, description: "'Repair' | 'Replace' | 'Sell As-Is'" },
              confidenceRating: { type: Type.NUMBER },
              summaryReason: { type: Type.STRING },
              keyFactors: { type: Type.ARRAY, items: { type: Type.STRING } },
              financialBreakdown: { type: Type.STRING },
              estimatedLifespanLeftYears: { type: Type.NUMBER },
            },
          },
        },
      });

      res.json({ success: true, data: JSON.parse(response.text || '{}') });
    } catch (error: any) {
      console.error('Error in /api/ai-repair-advisor:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  // Vite middleware for development vs static build for production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Applora Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

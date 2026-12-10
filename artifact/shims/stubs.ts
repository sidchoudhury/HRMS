// Email and AI need a real server; in the artifact preview they are switched off.
export default { createTransport: () => ({ sendMail: async () => { throw new Error('Email is not available in the preview'); } }) };
export class GoogleGenAI { constructor(_o?: unknown) {} models = { generateContent: async (): Promise<any> => { throw new Error('AI is not available in the preview'); } }; }

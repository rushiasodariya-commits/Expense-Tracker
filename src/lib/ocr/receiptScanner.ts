import Tesseract from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import { containsVerification, normalizeMerchant, parseBankDate, parseGroupedAmount } from '../automation';

export interface ScanResult {
  amount: number | null;
  occurred_at: string | null;
  note: string | null;
  category_id: string | null;
  rawText: string;
}

/**
 * Preprocesses an image to handle white text on colored backgrounds.
 * @param file The image file
 * @param invert Whether to invert the colors (useful for light-on-dark text)
 */
const preprocessImage = async (file: File, invert: boolean): Promise<string> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const source = URL.createObjectURL(file);
    img.onerror = () => { URL.revokeObjectURL(source); reject(new Error('The image could not be decoded.')); };
    img.onload = () => {
      URL.revokeObjectURL(source);
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 2200 / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('The browser cannot prepare the screenshot.'));
      
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imageData.data;
      
      for (let i = 0; i < data.length; i += 4) {
        let r = data[i], g = data[i+1], b = data[i+2];
        let gray = 0.299 * r + 0.587 * g + 0.114 * b;
        if (invert) {
          gray = 255 - gray; // Invert colors
        }
        // Boost contrast heavily
        gray = ((gray - 128) * 2.0) + 128;
        gray = Math.max(0, Math.min(255, gray));
        
        data[i] = data[i+1] = data[i+2] = gray;
      }
      ctx.putImageData(imageData, 0, 0);
      resolve(canvas.toDataURL('image/jpeg', 1.0));
    };
    img.src = source;
  });
};

type ReceiptPreset = { vendor: string | null; amount_cents: number | null; note: string | null; category_id: string | null };

export function parseReceiptText(text: string, presets: ReceiptPreset[]): ScanResult {
  const result: ScanResult = { amount: null, occurred_at: null, note: null, category_id: null, rawText: text };
  if (containsVerification(text)) return result;
  const totals = new Set<number>();
  const priced = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const total = /^\s*(?:grand total|net total|amount (?:paid|due)|total(?: amount)?)\s*[:=-]?\s*(?:(?:[₹$€£]|Rs\.?|INR)\s*)?(\d+(?:,\d+)*(?:\.\d+)?)(?![\d]|[.,]\d)/i.exec(line);
    if (total) {
      const cents = parseGroupedAmount(total[1]);
      if (cents) totals.add(cents);
    }
    if (/^\s*(?:subtotal|tax|change|cash tendered|discount)\b/i.test(line)) continue;
    for (const match of line.matchAll(/(?:[₹$€£]|\b(?:Rs\.?|INR\b))\s*(\d+(?:,\d+)*(?:\.\d+)?)(?![\d]|[.,]\d)/gi)) {
      const cents = parseGroupedAmount(match[1]);
      if (cents) priced.add(cents);
    }
  }
  const candidates = totals.size ? totals : priced;
  const cents = candidates.size === 1 ? [...candidates][0] : null;
  result.amount = cents === null ? null : cents / 100;
  result.occurred_at = parseBankDate(text) || null;

  const normalized = ' ' + normalizeMerchant(text) + ' ';
  const preset = presets.find(row => {
    const vendor = normalizeMerchant(row.vendor ?? '');
    return vendor && normalized.includes(' ' + vendor + ' ') && (row.amount_cents === null || row.amount_cents === cents);
  });
  if (preset) {
    result.note = preset.note;
    result.category_id = preset.category_id;
  }
  return result;
}

/**
 * Scans a receipt image, performs OCR, and extracts transaction data.
 */
export const scanReceiptImage = async (file: File, presets: ReceiptPreset[]): Promise<ScanResult> => {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 8_000_000) {
    throw new Error('Choose a PNG, JPG or WebP screenshot under 8 MB.');
  }
  const normalUrl = await preprocessImage(file, false);
  const invertedUrl = await preprocessImage(file, true);

  const worker = await Tesseract.createWorker('eng', 1, { workerPath, corePath, workerBlobURL: false });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT });
    const { data: { text: normalText } } = await worker.recognize(normalUrl);
    const { data: { text: invertedText } } = await worker.recognize(invertedUrl);
    return parseReceiptText(normalText + '\n' + invertedText, presets);
  } finally {
    await worker.terminate();
  }
};

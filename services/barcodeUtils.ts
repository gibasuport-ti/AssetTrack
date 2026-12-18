import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HTMLCanvasElementLuminanceSource,
  HybridBinarizer,
  MultiFormatReader,
} from "@zxing/library";

export interface DecodedBarcodeMatch {
  rawValue: string;
  bbox?: { x: number; y: number; width: number; height: number };
}

let sharedZxingReader: MultiFormatReader | null = null;

const getZxingReader = (): MultiFormatReader => {
  if (!sharedZxingReader) {
    const hints = new Map<DecodeHintType, unknown>();
    hints.set(DecodeHintType.TRY_HARDER, true);
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.CODE_128,
      BarcodeFormat.CODE_39,
      BarcodeFormat.CODE_93,
      BarcodeFormat.CODABAR,
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.ITF,
      BarcodeFormat.QR_CODE,
      BarcodeFormat.DATA_MATRIX,
      BarcodeFormat.PDF_417,
      BarcodeFormat.AZTEC,
      BarcodeFormat.RSS_14,
    ]);
    sharedZxingReader = new MultiFormatReader();
    sharedZxingReader.setHints(hints);
  }
  return sharedZxingReader;
};

export const createNativeBarcodeDetector = (): any | null => {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
    return null;
  }
  try {
    // @ts-ignore - BarcodeDetector is Chromium native Web API
    return new window.BarcodeDetector({
      formats: [
        "code_128",
        "code_39",
        "code_93",
        "codabar",
        "ean_13",
        "ean_8",
        "qr_code",
        "upc_a",
        "upc_e",
        "itf",
        "data_matrix",
        "pdf417",
        "aztec",
      ],
    });
  } catch {
    return null;
  }
};

export const decodeBarcodeWithZxing = (
  canvas: HTMLCanvasElement,
  tryRotated = false
): DecodedBarcodeMatch | null => {
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    return null;
  }

  const reader = getZxingReader();
  const source = new HTMLCanvasElementLuminanceSource(canvas, true);

  const attemptDecode = (bitmap: BinaryBitmap): DecodedBarcodeMatch | null => {
    try {
      const result = reader.decode(bitmap);
      const rawValue = String(result?.getText?.() || "").trim();
      if (!rawValue) return null;

      const points = result.getResultPoints?.() || [];
      let bbox: DecodedBarcodeMatch["bbox"];
      if (points.length >= 2) {
        const xs = points.map((p) => p.getX());
        const ys = points.map((p) => p.getY());
        const minX = Math.max(0, Math.min(...xs) - 10);
        const minY = Math.max(0, Math.min(...ys) - 10);
        const maxX = Math.min(canvas.width, Math.max(...xs) + 10);
        const maxY = Math.min(canvas.height, Math.max(...ys) + 10);
        bbox = {
          x: minX,
          y: minY,
          width: Math.max(24, maxX - minX),
          height: Math.max(20, maxY - minY),
        };
      }
      return { rawValue, bbox };
    } catch {
      return null;
    } finally {
      reader.reset();
    }
  };

  const directMatch = attemptDecode(new BinaryBitmap(new HybridBinarizer(source)));
  if (directMatch) return directMatch;

  if (tryRotated && source.isRotateSupported()) {
    const rotated = attemptDecode(
      new BinaryBitmap(new HybridBinarizer(source.rotateCounterClockwise()))
    );
    if (rotated) return { rawValue: rotated.rawValue };
  }

  return null;
};

export const decodeBarcodeFromCanvas = async (
  canvas: HTMLCanvasElement,
  nativeDetector?: any | null,
  tryRotated = false
): Promise<DecodedBarcodeMatch | null> => {
  if (!canvas || canvas.width === 0 || canvas.height === 0) {
    return null;
  }

  // 1. Native hardware-accelerated BarcodeDetector when available
  if (nativeDetector) {
    try {
      const barcodes = await nativeDetector.detect(canvas);
      if (Array.isArray(barcodes) && barcodes.length > 0) {
        const first = barcodes[0];
        const rawValue = String(first?.rawValue || "").trim();
        if (rawValue) {
          return {
            rawValue,
            bbox: first?.boundingBox
              ? {
                  x: Number(first.boundingBox.x || 0),
                  y: Number(first.boundingBox.y || 0),
                  width: Number(first.boundingBox.width || 0),
                  height: Number(first.boundingBox.height || 0),
                }
              : undefined,
          };
        }
      }
    } catch {
      // Fall through cleanly to universal ZXing decoder
    }
  }

  // 2. Universal pure-JS ZXing decoder (works on Windows Chrome, Firefox, Safari, iOS, file://)
  return decodeBarcodeWithZxing(canvas, tryRotated);
};

export const decodeAllBarcodesFromImage = async (
  img: HTMLImageElement
): Promise<DecodedBarcodeMatch[]> => {
  const results: DecodedBarcodeMatch[] = [];
  const seen = new Set<string>();
  const addMatch = (m: DecodedBarcodeMatch | null) => {
    if (!m || !m.rawValue) return;
    const key = m.rawValue.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(m);
  };

  const nativeDetector = createNativeBarcodeDetector();
  if (nativeDetector) {
    try {
      const detected = await nativeDetector.detect(img);
      if (Array.isArray(detected)) {
        for (const item of detected) {
          addMatch({
            rawValue: String(item?.rawValue || "").trim(),
            bbox: item?.boundingBox
              ? {
                  x: Number(item.boundingBox.x || 0),
                  y: Number(item.boundingBox.y || 0),
                  width: Number(item.boundingBox.width || 0),
                  height: Number(item.boundingBox.height || 0),
                }
              : undefined,
          });
        }
      }
    } catch {
      // Ignore native detector errors
    }
  }

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (width > 0 && height > 0) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(img, 0, 0, width, height);
      addMatch(decodeBarcodeWithZxing(canvas, true));
    }
  }

  return results;
};

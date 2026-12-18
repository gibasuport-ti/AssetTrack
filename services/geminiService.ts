import { createWorker, OEM, PSM } from "tesseract.js";
import { Asset } from "../types";

export interface DetectedText {
  text: string;
  topPercent: number;
  leftPercent: number;
  widthPercent: number;
  heightPercent: number;
  type: "serial" | "patrimonio" | "model" | "brand" | "code" | "generic" | string;
}

export interface OCRResult {
  fullText: string;
  detectedTexts: DetectedText[];
  suggestedSerial?: string;
  suggestedPatrimonio?: string;
  suggestedMarca?: string;
  suggestedModelo?: string;
}

const HOSTED_API_BASE = "https://ais-pre-pjjb2jie2ewffp6lf6g2rp-28350001985.us-west1.run.app";

const getCandidateEndpoints = (path: string): Array<{ url: string; timeoutMs: number }> => {
  const endpoints: Array<{ url: string; timeoutMs: number }> = [];
  const seen = new Set<string>();
  const isBrowser = typeof window !== "undefined";
  const isFile = isBrowser && window.location.protocol === "file:";
  const currentOrigin = isBrowser && !isFile ? window.location.origin : "";

  const pushEndpoint = (url: string, timeoutMs: number) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    endpoints.push({ url, timeoutMs });
  };

  if (isBrowser && !isFile) {
    pushEndpoint(path, 25000);
  }

  const injectedBase = isBrowser ? String((window as any).__CIRION_API_BASE__ || "").replace(/\/+$/, "") : "";
  if (injectedBase && injectedBase !== currentOrigin) {
    pushEndpoint(`${injectedBase}${path}`, isFile ? 4500 : 12000);
  }

  if (HOSTED_API_BASE && HOSTED_API_BASE !== currentOrigin) {
    pushEndpoint(`${HOSTED_API_BASE}${path}`, isFile ? 4000 : 12000);
  }

  if (isFile) {
    pushEndpoint(`http://localhost:3000${path}`, 2500);
  }

  return endpoints;
};

const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs: number): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

type ProxyContext = "analyze" | "ocr";

const postToGeminiProxy = async <T>(
  path: string,
  payload: unknown,
  context: ProxyContext
): Promise<T> => {
  const endpoints = getCandidateEndpoints(path);
  let lastServerError: string | null = null;

  for (const { url, timeoutMs } of endpoints) {
    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        timeoutMs
      );

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        // Static host or auth redirect returned HTML -> try next endpoint
        continue;
      }

      const data = await response.json();
      if (response.ok) {
        return data as T;
      }

      lastServerError = data?.error || `Erro HTTP ${response.status} ao consultar o servidor.`;
      // On local relative endpoint, a 4xx/5xx from our own server is authoritative
      if (url.startsWith("/")) {
        break;
      }
    } catch {
      // Network error, CORS, timeout or unreachable endpoint -> try next endpoint
      continue;
    }
  }

  const isLocalFile = typeof window !== "undefined" && window.location.protocol === "file:";

  if (context === "analyze") {
    if (lastServerError) {
      throw new Error(`Não foi possível gerar a ficha técnica no servidor: ${lastServerError}`);
    }
    throw new Error(
      isLocalFile
        ? "Não foi possível conectar ao servidor web para consultar a ficha técnica por IA a partir do arquivo HTML local. Acesse a versão Web conectada ou inicie o servidor local."
        : "Não foi possível conectar ao servidor para consultar a ficha técnica por IA. Verifique sua conexão e tente novamente."
    );
  }

  if (lastServerError) {
    throw new Error(`Não foi possível processar a leitura OCR no servidor: ${lastServerError}`);
  }
  throw new Error(
    isLocalFile
      ? "Servidor de OCR por IA indisponível no modo HTML local."
      : "Não foi possível conectar ao servidor para leitura OCR. Verifique sua conexão e tente novamente."
  );
};

// =========================================================
// LOCAL BROWSER OCR ENGINE FALLBACK (Google Lens Offline/HTML)
// Combines native BarcodeDetector + Tesseract.js OCR
// =========================================================

const KNOWN_BRANDS = [
  "LENOVO",
  "DELL",
  "HP",
  "HEWLETT-PACKARD",
  "APPLE",
  "CISCO",
  "FORTINET",
  "SAMSUNG",
  "MOTOROLA",
  "ZEBRA",
  "ACER",
  "ASUS",
  "MICROSOFT",
  "LOGITECH",
  "POLY",
  "JABRA",
  "EPSON",
  "BROTHER",
  "LG",
  "MIKROTIK",
  "UBIQUITI",
  "JUNIPER",
  "ARUBA",
  "HPE",
  "CIRION",
];

const MODEL_KEYWORDS = [
  "THINKPAD",
  "THINKBOOK",
  "IDEAPAD",
  "LATITUDE",
  "OPTIPLEX",
  "POWEREDGE",
  "PRECISION",
  "VOSTRO",
  "INSPIRON",
  "ELITEBOOK",
  "PROBOOK",
  "PRODESK",
  "ZBOOK",
  "CATALYST",
  "FORTIGATE",
  "MACBOOK",
  "IMAC",
  "SURFACE",
];

const loadImageElement = (src: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Falha ao decodificar a imagem capturada."));
    img.src = src;
  });
};

const clampPercent = (value: number, min = 0, max = 98): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value * 10) / 10));
};

const classifyTokenType = (raw: string, fullLine = ""): DetectedText["type"] => {
  const clean = raw.trim();
  const upper = clean.toUpperCase();
  const lineUpper = fullLine.toUpperCase();

  if (/^CIR(?:ION)?[-_\s]?\d{3,}/i.test(upper)) {
    return "patrimonio";
  }
  if (/(PATRIM|TOMBO|ASSET\s*TAG|TAG\b)/i.test(lineUpper) && /[A-Z0-9-]{4,}/.test(upper)) {
    return "patrimonio";
  }
  if (KNOWN_BRANDS.some((b) => upper === b || upper.includes(b))) {
    return "brand";
  }
  if (MODEL_KEYWORDS.some((m) => upper.includes(m))) {
    return "model";
  }
  if (
    (/(S\/N|SERIAL|SERVICE\s*TAG|\bSN\b)/i.test(lineUpper) && /^[A-Z0-9-]{5,24}$/i.test(clean)) ||
    (/^(?=.*[A-Z])(?=.*\d)[A-Z0-9-]{6,20}$/i.test(clean) && !/^CIRION/i.test(clean))
  ) {
    return "serial";
  }
  if (/^\d{8,20}$/.test(clean) || /^[A-Z0-9]{2,4}[-_][A-Z0-9]{3,}$/i.test(clean)) {
    return "code";
  }
  return "generic";
};

const detectBarcodesFromImage = async (
  img: HTMLImageElement
): Promise<Array<{ rawValue: string; bbox?: { x: number; y: number; width: number; height: number } }>> => {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
    return [];
  }
  try {
    // @ts-ignore - BarcodeDetector is Chromium native Web API
    const detector = new window.BarcodeDetector({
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
    const results = await detector.detect(img);
    return (Array.isArray(results) ? results : [])
      .map((item: any) => ({
        rawValue: String(item?.rawValue || "").trim(),
        bbox: item?.boundingBox
          ? {
              x: Number(item.boundingBox.x || 0),
              y: Number(item.boundingBox.y || 0),
              width: Number(item.boundingBox.width || 0),
              height: Number(item.boundingBox.height || 0),
            }
          : undefined,
      }))
      .filter((r) => r.rawValue.length > 0);
  } catch {
    return [];
  }
};

const parseStructuredFields = (
  fullText: string,
  detectedTexts: DetectedText[]
): Pick<OCRResult, "suggestedSerial" | "suggestedPatrimonio" | "suggestedMarca" | "suggestedModelo"> => {
  let suggestedSerial: string | undefined;
  let suggestedPatrimonio: string | undefined;
  let suggestedMarca: string | undefined;
  let suggestedModelo: string | undefined;

  const lines = fullText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // Serial explicit labels: S/N: XYZ, Serial: XYZ, Service Tag: XYZ
    if (!suggestedSerial) {
      const snMatch = line.match(/(?:S\/N|SERIAL(?:\s*NO\.?|\s*NUMBER)?|SERVICE\s*TAG|\bSN\b)\s*[:#-]?\s*([A-Z0-9-]{5,24})/i);
      if (snMatch?.[1]) {
        suggestedSerial = snMatch[1].trim();
      }
    }

    // Patrimonio explicit labels
    if (!suggestedPatrimonio) {
      const patLabelMatch = line.match(/(?:PATRIM[ÔO]NIO|TOMBO|ASSET\s*TAG)\s*[:#-]?\s*([A-Z0-9-]{4,24})/i);
      if (patLabelMatch?.[1]) {
        suggestedPatrimonio = patLabelMatch[1].trim();
      } else {
        const cirMatch = line.match(/\b(CIR(?:ION)?[-_\s]?\d{3,10})\b/i);
        if (cirMatch?.[1]) {
          suggestedPatrimonio = cirMatch[1].replace(/\s+/g, "-").toUpperCase();
        }
      }
    }

    // Brand detection (prefer OEM brands over CIRION if both appear)
    const upperLine = line.toUpperCase();
    for (const brand of KNOWN_BRANDS) {
      const brandRegex = new RegExp(`\\b${brand.replace("-", "[-\\s]?")}\\b`, "i");
      if (brandRegex.test(upperLine)) {
        if (!suggestedMarca || (suggestedMarca === "CIRION" && brand !== "CIRION")) {
          suggestedMarca = brand === "HEWLETT-PACKARD" ? "HP" : brand;
        }
      }
    }

    // Model detection
    if (!suggestedModelo) {
      const explicitModel = line.match(/(?:MODEL(?:O)?|M\/N)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\s._/-]{2,35})/i);
      if (explicitModel?.[1]) {
        suggestedModelo = explicitModel[1].trim();
      } else {
        for (const family of MODEL_KEYWORDS) {
          const familyRegex = new RegExp(`\\b(${family}[A-Z0-9\\s-]{0,24})`, "i");
          const m = line.match(familyRegex);
          if (m?.[1]) {
            suggestedModelo = m[1].trim();
            break;
          }
        }
      }
    }
  }

  // Fallback heuristics from detected items if explicit prefixes weren't printed
  if (!suggestedPatrimonio) {
    suggestedPatrimonio = detectedTexts.find((d) => d.type === "patrimonio")?.text;
  }
  if (!suggestedSerial) {
    suggestedSerial =
      detectedTexts.find((d) => d.type === "serial")?.text ||
      detectedTexts.find(
        (d) =>
          (d.type === "code" || /^[A-Z0-9-]{7,18}$/i.test(d.text)) &&
          d.text !== suggestedPatrimonio
      )?.text;
  }
  if (!suggestedMarca) {
    suggestedMarca = detectedTexts.find((d) => d.type === "brand")?.text?.toUpperCase();
  }
  if (!suggestedModelo) {
    suggestedModelo = detectedTexts.find((d) => d.type === "model")?.text;
  }

  return {
    suggestedSerial,
    suggestedPatrimonio,
    suggestedMarca,
    suggestedModelo,
  };
};

const runLocalBrowserOCR = async (base64Image: string): Promise<OCRResult> => {
  const img = await loadImageElement(base64Image);
  const imgWidth = img.naturalWidth || 1;
  const imgHeight = img.naturalHeight || 1;

  // 1. Run native BarcodeDetector (zero-network, instant)
  const barcodes = await detectBarcodesFromImage(img);
  const detectedTexts: DetectedText[] = [];
  const seenTexts = new Set<string>();

  const addDetected = (item: DetectedText) => {
    const clean = item.text.replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2) return;
    const key = clean.toUpperCase();
    if (seenTexts.has(key)) return;
    seenTexts.add(key);
    detectedTexts.push({ ...item, text: clean });
  };

  for (const bc of barcodes) {
    const b = bc.bbox;
    addDetected({
      text: bc.rawValue,
      leftPercent: b ? clampPercent((b.x / imgWidth) * 100) : 20,
      topPercent: b ? clampPercent((b.y / imgHeight) * 100) : 40,
      widthPercent: b ? clampPercent((b.width / imgWidth) * 100, 12, 85) : 50,
      heightPercent: b ? clampPercent((b.height / imgHeight) * 100, 6, 40) : 10,
      type: classifyTokenType(bc.rawValue),
    });
  }

  // 2. Run Tesseract.js OCR in browser WebWorker
  let ocrText = "";
  let ocrError: unknown = null;
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;

  try {
    const workerPromise = createWorker("por+eng", OEM.LSTM_ONLY, {
      workerBlobURL: true,
      errorHandler: (err) => {
        ocrError = err;
      },
    });

    worker = await Promise.race([
      workerPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Tempo esgotado ao carregar o motor OCR local.")), 30000)
      ),
    ]);

    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
    });

    const recognizeResult = await Promise.race([
      worker.recognize(base64Image, {}, { text: true, blocks: true }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Tempo esgotado ao processar a imagem no OCR local.")), 30000)
      ),
    ]);

    const page = recognizeResult?.data;
    ocrText = String(page?.text || "").trim();

    const blocks = Array.isArray(page?.blocks) ? page.blocks : [];
    for (const block of blocks) {
      const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
      for (const para of paragraphs) {
        const lines = Array.isArray(para?.lines) ? para.lines : [];
        for (const line of lines) {
          const lineText = String(line?.text || "").replace(/\s+/g, " ").trim();
          const lineConfidence = Number(line?.confidence ?? 0);
          const lb = line?.bbox;

          if (lineText && lineText.length >= 2 && lineConfidence >= 25 && lb) {
            addDetected({
              text: lineText,
              leftPercent: clampPercent((lb.x0 / imgWidth) * 100),
              topPercent: clampPercent((lb.y0 / imgHeight) * 100),
              widthPercent: clampPercent(((lb.x1 - lb.x0) / imgWidth) * 100, 10, 92),
              heightPercent: clampPercent(((lb.y1 - lb.y0) / imgHeight) * 100, 5, 40),
              type: classifyTokenType(lineText, lineText),
            });
          }

          // Also expose distinct codes/words (like Serial, Asset Tag, Brand) from the line
          const words = Array.isArray(line?.words) ? line.words : [];
          for (const word of words) {
            const wordText = String(word?.text || "")
              .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "")
              .trim();
            const wordConf = Number(word?.confidence ?? 0);
            const wb = word?.bbox;
            if (!wordText || wordText.length < 3 || wordConf < 35 || !wb) continue;

            const wordType = classifyTokenType(wordText, lineText);
            if (wordType !== "generic" || /^[A-Z0-9-]{6,}$/i.test(wordText)) {
              addDetected({
                text: wordText,
                leftPercent: clampPercent((wb.x0 / imgWidth) * 100),
                topPercent: clampPercent((wb.y0 / imgHeight) * 100),
                widthPercent: clampPercent(((wb.x1 - wb.x0) / imgWidth) * 100, 8, 80),
                heightPercent: clampPercent(((wb.y1 - wb.y0) / imgHeight) * 100, 5, 30),
                type: wordType,
              });
            }
          }
        }
      }
    }
  } catch (err) {
    ocrError = err;
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // ignore termination error
      }
    }
  }

  // Combine barcodes + OCR text
  const barcodeLines = barcodes
    .map((b) => b.rawValue)
    .filter((code) => !ocrText.toUpperCase().includes(code.toUpperCase()));
  const combinedFullText = [...barcodeLines, ocrText].filter(Boolean).join("\n").trim();

  if (!combinedFullText && ocrError && barcodes.length === 0) {
    throw new Error(
      "Não foi possível executar o leitor OCR offline. Verifique sua conexão com a internet para carregar o pacote de idiomas do Google Lens ou tente a aba Código de Barras."
    );
  }

  const structured = parseStructuredFields(combinedFullText, detectedTexts);

  return {
    fullText: combinedFullText,
    detectedTexts: detectedTexts.slice(0, 25),
    ...structured,
  };
};

export const geminiService = {
  analyzeInventory: async (assets: Asset[]): Promise<string> => {
    const compactAssets = assets.map((a) => ({
      TipoEquipamento: a.TipoEquipamento || "",
      marca: a.marca || "",
      modelo: a.modelo || "",
      serial: a.serial || "",
      NumeroPatrimonio: a.NumeroPatrimonio || "",
    }));

    const data = await postToGeminiProxy<{ result?: string }>(
      "/api/gemini/analyze",
      { assets: compactAssets },
      "analyze"
    );

    return data.result || "Nenhum dado retornado.";
  },

  performOCR: async (base64Image: string, mimeType: string = "image/jpeg"): Promise<OCRResult> => {
    try {
      return await postToGeminiProxy<OCRResult>(
        "/api/gemini/ocr",
        {
          image: base64Image,
          mimeType,
        },
        "ocr"
      );
    } catch {
      // Fallback real em navegador (Tesseract.js + BarcodeDetector) para funcionar no HTML autônomo / offline
      return await runLocalBrowserOCR(base64Image);
    }
  },
};

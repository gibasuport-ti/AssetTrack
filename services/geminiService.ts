import { Asset } from "../types";

export interface DetectedText {
  text: string;
  topPercent: number;
  leftPercent: number;
  widthPercent: number;
  heightPercent: number;
  type: 'serial' | 'patrimonio' | 'model' | 'brand' | 'code' | 'generic' | string;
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

const getCandidateEndpoints = (path: string): string[] => {
  const endpoints: string[] = [];
  if (typeof window !== "undefined" && window.location.protocol !== "file:") {
    endpoints.push(path);
  }
  endpoints.push(`${HOSTED_API_BASE}${path}`);
  return endpoints;
};

const postToGeminiProxy = async <T>(path: string, payload: any): Promise<T> => {
  const endpoints = getCandidateEndpoints(path);
  let lastServerError: string | null = null;

  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        // Static file host returned HTML (e.g. 404 fallback page) -> try next endpoint
        continue;
      }

      const data = await response.json();
      if (response.ok) {
        return data as T;
      }

      // Server responded with JSON error: keep the real diagnostic message
      lastServerError = data?.error || `Erro HTTP ${response.status} ao consultar o servidor.`;
      break;
    } catch {
      // Network error or unreachable local route -> try next endpoint
      continue;
    }
  }

  if (lastServerError) {
    throw new Error(`Não foi possível gerar a ficha técnica no servidor: ${lastServerError}`);
  }

  const isLocalFile = typeof window !== "undefined" && window.location.protocol === "file:";
  throw new Error(
    isLocalFile
      ? "Não foi possível conectar ao servidor web para gerar a ficha técnica a partir do arquivo HTML local. Acesse a versão Web conectada ou verifique sua conexão com a internet."
      : "Não foi possível conectar ao servidor para consultar a ficha técnica por IA. Verifique sua conexão e tente novamente."
  );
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

    const data = await postToGeminiProxy<{ result?: string }>("/api/gemini/analyze", {
      assets: compactAssets,
    });

    return data.result || "Nenhum dado retornado.";
  },

  performOCR: async (base64Image: string, mimeType: string = "image/jpeg"): Promise<OCRResult> => {
    return await postToGeminiProxy<OCRResult>("/api/gemini/ocr", {
      image: base64Image,
      mimeType,
    });
  },
};

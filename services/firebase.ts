import { initializeApp, getApp, getApps } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDocFromServer
} from 'firebase/firestore';
import defaultFirebaseConfig from '../firebase-applet-config.json';

type FirebaseAppletConfig = typeof defaultFirebaseConfig & { firestoreDatabaseId?: string };

// Obter a configuração a ser utilizada (personalizada do local ou a padrão)
let firebaseConfig: FirebaseAppletConfig = defaultFirebaseConfig;
let isUsingCustomConfig = false;
try {
  const savedConfig = typeof window !== 'undefined' ? localStorage.getItem('assettrack_custom_firebase_config') : null;
  if (savedConfig) {
    const parsed = JSON.parse(savedConfig);
    const hasValidKeys =
      parsed &&
      typeof parsed.projectId === 'string' &&
      typeof parsed.apiKey === 'string' &&
      parsed.projectId.trim().length > 3 &&
      parsed.apiKey.trim().length > 10 &&
      !parsed.apiKey.includes('...') &&
      !parsed.projectId.includes('...');

    if (hasValidKeys) {
      const sameProject = parsed.projectId.trim() === defaultFirebaseConfig.projectId;
      firebaseConfig = {
        ...(sameProject ? defaultFirebaseConfig : {}),
        ...parsed,
        firestoreDatabaseId:
          parsed.firestoreDatabaseId ||
          (sameProject ? defaultFirebaseConfig.firestoreDatabaseId : undefined),
      };
      isUsingCustomConfig = !sameProject;
    } else if (typeof window !== 'undefined') {
      localStorage.removeItem('assettrack_custom_firebase_config');
    }
  }
} catch (e) {
  console.error('Erro ao analisar configuração personalizada do Firebase:', e);
}

// Inicializa o Firebase (garante apenas uma instância ativa no desenvolvimento/HMR)
const apps = getApps();
const app = apps.length === 0 ? initializeApp(firebaseConfig) : getApp();

// Inicializa o Firestore evitando bloqueios de cache multi-tab em iframes e falhas de WebChannel em proxies
let firestoreInstance;
try {
  firestoreInstance = initializeFirestore(
    app,
    { experimentalForceLongPolling: true },
    firebaseConfig.firestoreDatabaseId
  );
} catch (e) {
  firestoreInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db = firestoreInstance;

// Inicializa o Auth
export const auth = getAuth(app);

async function testConnection(retried = false) {
  if (typeof window === 'undefined') return;
  if (window.location.protocol === 'file:' || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return;
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      if (!retried) {
        setTimeout(() => {
          void testConnection(true);
        }, 1500);
        return;
      }
      if (isUsingCustomConfig) {
        try {
          localStorage.removeItem('assettrack_custom_firebase_config');
        } catch {}
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export default app;


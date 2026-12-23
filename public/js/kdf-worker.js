import { stretch } from './crypto.js';

onmessage = ({ data }) => {
  try {
    const out = stretch(data.password, data.kdf);
    postMessage({ out }, [out.buffer]);
  } catch (e) {
    postMessage({ error: String(e.message || e) });
  }
};

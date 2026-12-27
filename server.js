import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.static(__dirname, {
  setHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const reqUrl = new URL(res.req.url || '/', 'http://localhost');
      if (reqUrl.searchParams.has('v')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    } catch (_) {
      // Unveraenderte Standard-Header bei unerwarteter URL
    }
  },
}));

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${PORT}`);
});

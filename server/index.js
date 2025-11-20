require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3001;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || 'gpt-4o-realtime-preview-2024-12-17';
const REALTIME_SERVER_URL = process.env.OPENAI_REALTIME_URL || 'https://api.openai.com/v1/realtime';

if (!OPENAI_API_KEY) {
  console.warn('⚠️  OPENAI_API_KEY is not set. /api/realtime-session will fail until it is configured.');
}

app.use(cors());
app.use(express.json());

app.get('/api/health', (_, res) => {
  res.json({ status: 'ok', model: REALTIME_MODEL });
});

app.get('/api/realtime-session', async (_, res) => {
  if (!OPENAI_API_KEY) {
    return res.status(500).json({ error: 'Server is missing OPENAI_API_KEY configuration.' });
  }

  try {
    const response = await fetch('https://api.openai.com/v1/realtime/sessions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: REALTIME_MODEL,
        voice: 'alloy',
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      console.error('Failed to create realtime session', data);
      return res.status(response.status).json({
        error: data.error?.message || 'Failed to create realtime session',
      });
    }

    return res.json({
      id: data.id,
      expires_at: data.expires_at,
      client_secret: data.client_secret?.value,
      server_url: REALTIME_SERVER_URL,
      socket_url: `${REALTIME_SERVER_URL.replace(/\/$/, '')}?model=${encodeURIComponent(REALTIME_MODEL)}`,
      model: REALTIME_MODEL,
    });
  } catch (error) {
    console.error('Error creating realtime session', error);
    res.status(500).json({ error: 'Unexpected error creating realtime session' });
  }
});

const distPath = path.join(__dirname, '..', 'frontend', 'dist');
const hasFrontendBuild = fs.existsSync(distPath);

if (hasFrontendBuild) {
  app.use(express.static(distPath));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      return next();
    }

    res.sendFile(path.join(distPath, 'index.html'), (err) => {
      if (err) {
        next(err);
      }
    });
  });
} else {
  console.warn('ℹ️  No frontend build found. Run `npm run frontend:build` before serving production assets.');
}

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

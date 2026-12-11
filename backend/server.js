import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import api from './routes/api.js';

const app = express();
const port = Number(process.env.PORT || 3000);
const origins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5500').split(',').map((value) => value.trim());
app.use(helmet());
app.use(cors({ origin: origins }));
app.use(express.json({ limit: '1mb' }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api', api);
app.use((error, _req, res, _next) => {
  console.error(error);
  if (error?.name === 'MulterError' || error?.status === 400) return res.status(400).json({ error: error.message });
  res.status(500).json({ error: 'The server could not complete this request.' });
});
app.listen(port, () => console.log(`Waste monitoring API listening on port ${port}`));

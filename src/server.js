import { app } from './app.js';
import { readConfig } from './config/env.js';

const { PORT } = readConfig(process.env);
app.listen(PORT, () => console.log(`Tomato Live listening on port ${PORT}`));

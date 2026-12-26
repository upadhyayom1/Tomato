import { log } from '../../src/logger.js';
import { SIMULATOR_PROFILES, runSimulation } from './engine.js';

function parseArgs(argv) {
  const options = {
    baseUrl: process.env.SIMULATOR_URL || 'http://127.0.0.1:3000',
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || '',
    profile: 'default',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!value) throw new Error('INVALID_ARGS');
    i += 1;

    switch (key) {
      case '--url': options.baseUrl = value; break;
      case '--profile': options.profile = value; break;
      case '--webhook-secret': options.webhookSecret = value; break;
      case '--orders': options.orders = Number(value); break;
      case '--riders': options.riders = Number(value); break;
      case '--restaurants': options.restaurants = Number(value); break;
      case '--customers': options.customers = Number(value); break;
      case '--capacity': options.riderCapacity = Number(value); break;
      case '--arrival-seconds': options.arrivalWindowSeconds = Number(value); break;
      case '--ping-ms': options.pingIntervalMs = Number(value); break;
      case '--poll-ms': options.pollIntervalMs = Number(value); break;
      case '--pickup-delay-ms': options.pickupDelayMs = Number(value); break;
      case '--deliver-delay-ms': options.deliverDelayMs = Number(value); break;
      case '--max-drain-ms': options.maxDrainMs = Number(value); break;
      default: throw new Error('INVALID_ARGS');
    }
  }

  const preset = SIMULATOR_PROFILES[options.profile];
  if (!preset) throw new Error('INVALID_PROFILE');
  if (!options.webhookSecret) throw new Error('MISSING_WEBHOOK_SECRET');

  return { ...preset, ...options };
}

async function main() {
  let config;
  try {
    config = parseArgs(process.argv.slice(2));
  } catch (err) {
    const code = err?.message === 'MISSING_WEBHOOK_SECRET'
      ? 'INVALID_PAYMENT_WEBHOOK_SECRET'
      : 'INVALID_ARGS';
    log.error('simulator.config_failed', { role: 'simulator', code });
    process.exitCode = 1;
    return;
  }

  try {
    const summary = await runSimulation(config);
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    if (summary.failed || summary.remaining || summary.duplicate_assignments ||
        summary.observed_capacity_breaches || summary.server_errors || summary.network_errors ||
        summary.sse_first_event_ms == null || !Object.values(summary.checks).every(Boolean)) {
      process.exitCode = 1;
    }
  } catch {
    log.error('simulator.run_failed', { role: 'simulator', code: 'SIMULATION_FAILED' });
    process.exitCode = 1;
  }
}

void main();

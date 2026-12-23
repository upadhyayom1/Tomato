import { createRoot } from 'react-dom/client';
import { Suspense } from 'react';
import App from './App.tsx';
import './index.css';
import { startLive } from './services/live';
import { useAppStore } from './store/useAppStore';

const root = createRoot(document.getElementById('root')!);
async function start() {
  if (useAppStore.getState().mode === 'connected') {
    root.render(
      <main className="grid min-h-screen place-content-center text-center">
        <img className="mx-auto w-12 mb-4" src="/logo.svg" alt="" />
        Opening Tomato Kitchen…
      </main>,
    );
    try {
      await startLive();
    } catch (error) {
      root.render(
        <main className="grid min-h-screen place-content-center gap-5 text-center">
          <h1>Unable to open Tomato Kitchen</h1>
          <p>{error instanceof Error ? error.message : 'Network error'}</p>
          <button onClick={() => location.reload()}>Retry</button>
          <button onClick={() => useAppStore.getState().setMode('demo')}>Open offline demo</button>
        </main>,
      );
      return;
    }
  }
  root.render(
    <Suspense fallback={<p>Loading view…</p>}>
      <App />
    </Suspense>,
  );
}
void start();

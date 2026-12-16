import * as Sentry from '@sentry/react';
import { StartClient } from '@tanstack/react-start/client';
import { StrictMode, startTransition } from 'react';
import { hydrateRoot } from 'react-dom/client';

import { getRouter } from './router';

function getSentryTracesSampleRate() {
  const configuredRate = import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE;

  if (configuredRate !== undefined && configuredRate !== '') {
    const parsedRate = Number(configuredRate);
    if (Number.isFinite(parsedRate) && parsedRate >= 0 && parsedRate <= 1) {
      return parsedRate;
    }
  }

  return import.meta.env.PROD ? 0.1 : 1.0;
}

function consumeShareFragment() {
  const sharePath = window.location.pathname.match(
    /\/share\/([0-9a-f-]{36})\/?$/i,
  );
  if (sharePath && /^#[0-9a-f-]{36}$/i.test(window.location.hash)) {
    sessionStorage.setItem(
      `cadam-share:${sharePath[1]}`,
      window.location.hash.slice(1),
    );
    history.replaceState(
      history.state,
      '',
      window.location.pathname + window.location.search,
    );
    return true;
  }
  return false;
}

consumeShareFragment();
// Opening a replacement link in this tab only changes the fragment.
window.addEventListener('hashchange', () => {
  if (consumeShareFragment()) window.location.reload();
});

const router = getRouter();

Sentry.init({
  dsn: import.meta.env.VITE_SENTRY_DSN ?? '',
  environment: import.meta.env.VITE_SENTRY_ENVIRONMENT ?? 'local',
  integrations: [Sentry.tanstackRouterBrowserTracingIntegration(router)],
  tracesSampleRate: getSentryTracesSampleRate(),
});

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <StartClient />
    </StrictMode>,
  );
});

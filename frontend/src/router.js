// frontend/src/router.js

import { useEffect, useState } from 'react';

/**
 * Four routes do not justify a routing dependency. Hash routing also means the
 * static build works on Cloudflare Pages without any rewrite rules.
 *
 * @returns {{ path: string, params: string[] }}
 */
export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash || '#/');

  useEffect(() => {
    const onChange = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const segments = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { path: segments[0] ?? '', params: segments.slice(1) };
}

const JOB_PATH = /^\/job\/([^/]+)\/?$/;

/**
 * 20261230 ++ RG #checkout_comes_back_to_a_path
 * Stripe and PayPal send the payer back to /job/<id>?paid=1. A fragment in the return URL
 * would depend on how each provider appends its own parameters, so the path is translated
 * here instead.
 *
 * @param {string} pathname
 * @returns {string | null} the address to replace it with, null when there is nothing to do
 */
export function hashUrlForPath(pathname) {
  const match = JOB_PATH.exec(pathname);
  return match ? `/#/job/${match[1]}` : null;
}

/** @param {string} to */
export function navigate(to) {
  window.location.hash = to;
}

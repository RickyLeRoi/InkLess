// backend/src/http/clientAddress.js

/**
 * 20260831 ++ RG #forgeable_client_ip
 * Who a request is "from" has two different answers here, and using the wrong one is
 * what made every rate limit decorative.
 *
 * Public traffic arrives browser -> Cloudflare -> cloudflared -> nginx -> here, and
 * every hop *appends* to X-Forwarded-For rather than replacing it. So the leftmost
 * entry of that header is written by the caller, and anything keyed on it is reset by
 * sending a different value. `CF-Connecting-IP` is the opposite: Cloudflare overwrites
 * it at the edge on every request, so a client cannot dictate it from the internet.
 *
 * The hardware and admin surfaces are also reachable directly on the LAN, with no
 * proxy in front. There no header means anything at all, and only the socket the
 * bytes actually came in on is trustworthy.
 */

import { isIPv6 } from 'node:net';

const CLOUDFLARE_CLIENT_IP = 'cf-connecting-ip';
const GROUPS_IN_A_64 = 4;

/**
 * 20261230 ++ RG #ipv6_budget_per_network
 * A home connection is handed a whole /64: keyed on the full address, one visitor has more
 * identities than any limit can count.
 *
 * @param {string} address
 * @returns {string}
 */
export function networkOf(address) {
  const bare = address.split('%')[0];
  if (!isIPv6(bare)) return address;
  if (bare.toLowerCase().startsWith('::ffff:') && bare.includes('.')) return bare.slice(7);

  // URL is the one parser in the standard library that returns the canonical spelling.
  const canonical = new URL(`http://[${bare}]/`).hostname.slice(1, -1);
  const [head, tail] = canonical.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array(zeros).fill('0'), ...right];
  return `${groups.slice(0, GROUPS_IN_A_64).join(':')}::/64`;
}

/**
 * Rate-limit key for the public API.
 *
 * There are exactly two ways to reach this application, and each has one honest
 * answer. Through the tunnel, `CF-Connecting-IP` is the edge's own view of the
 * visitor. Straight at the port on the LAN, no header means anything and the socket
 * is all there is.
 *
 * Deliberately never `request.ip`: that is resolved from X-Forwarded-For, and on the
 * direct path there is no proxy to vouch for it, so it is once again the caller's to
 * write. Falling back to it looked right and left the whole bypass in place on the
 * LAN — which is exactly the surface the topology deliberately leaves open.
 *
 * @param {import('fastify').FastifyRequest} request
 * @returns {string}
 */
export function publicClientKey(request) {
  const header = request.headers[CLOUDFLARE_CLIENT_IP];
  if (typeof header === 'string' && header !== '') return networkOf(header);
  return networkOf(socketAddress(request));
}

/**
 * The only address no header can move.
 *
 * Used to throttle admin logins and to fence `/internal`: both are reachable straight
 * off the LAN, where honouring a forwarding header would let the caller pick the
 * identity they are throttled or authorised as.
 *
 * @param {import('fastify').FastifyRequest} request
 * @returns {string}
 */
export function socketAddress(request) {
  return request.socket.remoteAddress ?? 'unknown';
}

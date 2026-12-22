// Disposable test fixture only. Never import from application code.
export const bookingPath = '/api/tzfd/v1/bookings';

function loopbackBookingTarget(value) {
  const u = new URL(value);
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port ||
      u.username || u.password || u.pathname !== bookingPath || u.search || u.hash) {
    throw new Error('A disposable loopback booking receiver is required');
  }
  return u;
}

export function createBookingReplyRelay(target, { dropFirstConfirmedReply = false } = {}) {
  const url = loopbackBookingTarget(target);
  let dropPending = dropFirstConfirmedReply;
  return async (body, incomingHeaders) => {
    const headers = new Headers();
    for (const [name, value] of new Headers(incomingHeaders)) {
      if (name === 'content-type' || name.startsWith('x-tzfd-')) headers.set(name, value);
    }
    const upstream = await fetch(url, { method: 'POST', body, headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
    const bytes = Buffer.from(await upstream.arrayBuffer());
    // A local drop marker never becomes a synthetic successful acknowledgement.
    if (dropPending && upstream.status === 200) {
      dropPending = false;
      return { upstreamStatus: upstream.status, status: 503, headers: {}, body: Buffer.alloc(0) };
    }
    const replyHeaders = {};
    for (const [name, value] of upstream.headers) {
      if (name === 'content-type' || name.startsWith('x-tzfd-')) replyHeaders[name] = value;
    }
    return { upstreamStatus: upstream.status, status: upstream.status, headers: replyHeaders, body: bytes };
  };
}

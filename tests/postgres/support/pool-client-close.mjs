// Test-only: pg-pool.end() can finish before the removed clients close their sockets.
// Observe each client's real end event so a disposable database is never force-dropped early.
export function observePoolClientClosure(pool) {
  const closedClients = [];
  pool.on('connect', (client) => {
    closedClients.push(new Promise((resolve) => client.once('end', resolve)));
  });
  return async function closePool(timeoutMs = 5000) {
    let timer;
    try {
      await Promise.race([
        (async () => {
          await pool.end();
          await Promise.all(closedClients);
        })(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timed out waiting for disposable PostgreSQL pool clients to close')), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}

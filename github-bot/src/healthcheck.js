// Run by the container's HEALTHCHECK: 0 when the bot says it is well, 1 when it says what is wrong or says nothing.
try {
  const response = await fetch(`http://127.0.0.1:${process.env.HEALTH_PORT?.trim() || 8377}/`, { signal: AbortSignal.timeout(4000) });
  process.stdout.write(await response.text());
  process.exitCode = response.ok ? 0 : 1;
} catch {
  process.stdout.write("the bot does not answer\n");
  process.exitCode = 1;
}

try {
  process.loadEnvFile?.()
} catch {
  // .env is optional; defaults and environment variables apply when absent.
}

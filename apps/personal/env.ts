// Loads the app's own `.env` before anything reads the environment; a missing file means the variables are set already.
import { join } from "node:path";
import { loadEnvFile } from "node:process";

try {
  loadEnvFile(join(import.meta.dirname, ".env"));
} catch {
  // No .env file.
}

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep the SQLite index cache out of ~/.cache during tests.
process.env.XMARK_CACHE_DIR = mkdtempSync(join(tmpdir(), 'xmark-cache-'))

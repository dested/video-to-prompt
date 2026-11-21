import { parentPort, workerData } from 'node:worker_threads'
import { runDiarizer } from './diarize-core.js'

/**
 * The diarizer's native call blocks its thread for as long as it runs (a
 * minute or more on an hour of audio), so it runs here, off the main thread:
 * progress keeps drawing and the frame pass keeps reading while it works.
 * `workerData` is validated inside runDiarizer.
 */
runDiarizer(workerData)
  .then((turns) => parentPort?.postMessage({ ok: true, turns }))
  .catch((error: unknown) =>
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  )

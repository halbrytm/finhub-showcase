// What a category write answers to the screen (job 4 step 1.2). Types only, so the client
// component can import it without pulling in the code that reads a session.

export type CategoryOutcome = { ok: true } | { ok: false; error: string };

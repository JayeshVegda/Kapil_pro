// Four casting runs were recorded together on a single 22 November chitty.
function correctCount(app, from, to) {
  app.db().newQuery(`UPDATE casting_sessions SET unit = {:to}
    WHERE id = '5nw9ucr6yy73l3o' AND substr(date, 1, 10) = '2026-11-22' AND unit = {:from}
      AND abs(total_input_kg - 596) < 0.001 AND abs(total_input_cost - 472370) < 0.01
      AND abs(total_wire_out - 1395.8) < 0.001 AND abs(total_mel - 43.3) < 0.001
      AND (SELECT count(*) FROM casting_batches WHERE session = casting_sessions.id) = 1`)
    .bind({ from, to }).execute()
}

migrate((app) => correctCount(app, 1, 4), (app) => correctCount(app, 4, 1))

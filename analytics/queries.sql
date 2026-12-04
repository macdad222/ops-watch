-- Standard ops-watch triage queries (run via: ./owq "<sql>")

-- Q1: error-burst triage — which sources emitted errors in a window?
SELECT source, level, count(*) n, min(src_ts) first, max(src_ts) last
FROM ev
WHERE level IN ('error','warn')
  AND src_ts >= 'WINDOW_START' AND src_ts < 'WINDOW_END'
GROUP BY 1,2 ORDER BY n DESC;

-- Q2: today's event volume by source x level
SELECT source, level, count(*) n
FROM ev
WHERE received_at >= current_date
GROUP BY 1,2 ORDER BY n DESC LIMIT 25;

-- Q3: sample messages for a source+level in a window (root-cause reading)
SELECT src_ts, program, substr(message,1,220) msg
FROM ev
WHERE source='SOURCE' AND level='error'
  AND src_ts >= 'WINDOW_START' AND src_ts < 'WINDOW_END'
ORDER BY src_ts LIMIT 20;

-- Q4: pings sent (card volume)
SELECT count(*) pings FROM pings;

-- Q5: label feedback stats (useful/noise/mute)
SELECT label, count(*) n FROM labels GROUP BY 1 ORDER BY n DESC;

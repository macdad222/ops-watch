-- ops-watch DuckDB analytics layer (READ-ONLY over data/*.jsonl)
-- Covers live events.jsonl + rotated processed/events-*.jsonl history.
-- json_valid guards tolerate: raw syslog lines, non-JSON envelope payloads,
-- and rare multi-line records split by the raw-line reader.
-- usage: ./owq "<sql>"   or   ./owq -f queries.sql
CREATE OR REPLACE VIEW ev_raw AS
SELECT line FROM read_csv(
  ['/home/chris/ops-watch/data/events.jsonl','/home/chris/ops-watch/data/processed/events-*.jsonl'],
  columns={'line':'VARCHAR'}, delim='\n', header=false, quote='', escape='',
  ignore_errors=true, strict_mode=false)
WHERE line LIKE '{%';

CREATE OR REPLACE VIEW ev AS
SELECT
  CASE WHEN json_valid(line) THEN json_extract_string(line, '$.received_at') END::TIMESTAMP AS received_at,
  CASE WHEN json_valid(line) THEN json_extract_string(line, '$.peer') END                    AS peer,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.source') END         AS source,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.host') END           AS host,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.program') END        AS program,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.detected_level') END AS level,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.timestamp') END      AS src_ts,
  CASE WHEN json_valid(inner_line) THEN json_extract_string(inner_line, '$.message') END        AS message
FROM (SELECT line, CASE WHEN json_valid(line) THEN json_extract_string(line, '$.line') END AS inner_line FROM ev_raw);

CREATE OR REPLACE VIEW pings AS
SELECT * FROM read_json_auto('/home/chris/ops-watch/data/pings.jsonl', maximum_object_size=67108864, ignore_errors=true);

CREATE OR REPLACE VIEW labels AS
SELECT * FROM read_json_auto('/home/chris/ops-watch/data/labels.jsonl', maximum_object_size=67108864, ignore_errors=true);

CREATE OR REPLACE VIEW unscored AS
SELECT * FROM read_json_auto('/home/chris/ops-watch/data/unscored.jsonl', maximum_object_size=67108864, ignore_errors=true);

CREATE OR REPLACE VIEW held AS
SELECT * FROM read_json_auto('/home/chris/ops-watch/data/held.jsonl', maximum_object_size=67108864, ignore_errors=true);

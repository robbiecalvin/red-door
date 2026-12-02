-- Offline rehearsal artifact. Run only on an explicitly approved database copy.
BEGIN;

CREATE FUNCTION pg_temp.approximate_member_point(value jsonb) RETURNS jsonb
LANGUAGE SQL IMMUTABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(value) <> 'object' THEN value ELSE
    (value - 'lat' - 'lng')
      || CASE WHEN jsonb_typeof(value->'lat') = 'number' AND abs((value->>'lat')::numeric) <= 90
           THEN jsonb_build_object('lat', floor((value->>'lat')::numeric * 100 + 0.5) / 100)
           ELSE '{}'::jsonb END
      || CASE WHEN jsonb_typeof(value->'lng') = 'number' AND abs((value->>'lng')::numeric) <= 180
           THEN jsonb_build_object('lng', floor((value->>'lng')::numeric * 100 + 0.5) / 100)
           ELSE '{}'::jsonb END
    END
$$;

UPDATE profiles
SET travel_mode_json = CASE WHEN travel_mode_json->'enabled' = 'true'::jsonb
  THEN pg_temp.approximate_member_point(travel_mode_json) ELSE travel_mode_json - 'lat' - 'lng' END
WHERE jsonb_typeof(travel_mode_json) = 'object';

UPDATE auth_users
SET plus_data = jsonb_set(plus_data, '{customerImport,scheduledLocations}',
  (SELECT COALESCE(jsonb_agg(pg_temp.approximate_member_point(value) ORDER BY position), '[]'::jsonb)
   FROM jsonb_array_elements(plus_data#>'{customerImport,scheduledLocations}')
     WITH ORDINALITY AS schedule(value, position)))
WHERE jsonb_typeof(plus_data#>'{customerImport,scheduledLocations}') = 'array';

DROP FUNCTION pg_temp.approximate_member_point(jsonb);
COMMIT;

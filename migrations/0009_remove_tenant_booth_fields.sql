UPDATE registrations
SET payload_json = json_remove(payload_json, '$.crewCount', '$.needs', '$.electricityNeed', '$.watts')
WHERE kind = 'tenant'
  AND (json_type(payload_json, '$.crewCount') IS NOT NULL
    OR json_type(payload_json, '$.needs') IS NOT NULL
    OR json_type(payload_json, '$.electricityNeed') IS NOT NULL
    OR json_type(payload_json, '$.watts') IS NOT NULL);

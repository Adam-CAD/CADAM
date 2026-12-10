-- Private mesh broadcasts are published by the service role.
CREATE POLICY "Subscribe to own mesh updates" ON realtime.messages
FOR SELECT TO authenticated
USING (extension = 'broadcast' AND realtime.topic() = 'mesh-updates-' || (SELECT auth.uid())::text);

CREATE POLICY "Restrict mesh subscriptions" ON realtime.messages
AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (realtime.topic() NOT LIKE 'mesh-updates-%'
    OR (extension = 'broadcast' AND realtime.topic() = 'mesh-updates-' || (SELECT auth.uid())::text));

CREATE POLICY "Reserve mesh publishing for services" ON realtime.messages
AS RESTRICTIVE FOR INSERT TO anon, authenticated
WITH CHECK (realtime.topic() NOT LIKE 'mesh-updates-%');

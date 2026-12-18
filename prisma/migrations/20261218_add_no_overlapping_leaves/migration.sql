-- Prevent overlapping PENDING or APPROVED leave requests for the same employee
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE OR REPLACE FUNCTION immutable_to_date(d text) RETURNS date AS $$
  SELECT d::date;
$$ LANGUAGE sql IMMUTABLE STRICT;

ALTER TABLE "LeaveRequest"
ADD CONSTRAINT no_overlapping_leaves
EXCLUDE USING gist (
  "employeeId" WITH =,
  daterange(immutable_to_date("fromDate"), immutable_to_date("toDate"), '[]') WITH &&
)
WHERE (status IN ('PENDING', 'APPROVED'));

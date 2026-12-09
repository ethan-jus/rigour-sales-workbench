#!/usr/bin/env python3
"""Collect one DEV work day's evidence without changing business records."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
import subprocess
from uuid import UUID


def evidence_sql(work_day):
    # UUID normalization rejects SQL fragments; every result is scoped to this day.
    day = str(UUID(work_day))
    return f"""
SET SESSION time_zone='+00:00';
SET SESSION TRANSACTION READ ONLY;
START TRANSACTION WITH CONSISTENT SNAPSHOT;
SET @day=UUID_TO_BIN('{day}');
SET @tenant=(SELECT tenant_id FROM rigour_sales.sales_work_day WHERE id=@day);
SELECT COUNT(*) AS scope_count FROM rigour_sales.sales_work_day WHERE id=@day AND tenant_id=@tenant;
SELECT 'WORK_DAY_AND_FIELD_POLICY' AS section;
SELECT BIN_TO_UUID(w.id) AS work_day_id,w.business_date,w.timezone_id,w.status,
 w.checked_in_at,w.checked_out_at,w.version,w.evidence_quality,
 BIN_TO_UUID(p.id) AS policy_id,p.version_no,p.location_sample_interval_seconds,
 p.location_upload_interval_seconds,p.minimum_location_accuracy_meters,p.offline_upload_deadline_minutes
FROM rigour_sales.sales_work_day w JOIN rigour_sales.sales_field_policy_version p
 ON p.tenant_id=w.tenant_id AND p.id=w.field_policy_version_id
WHERE w.tenant_id=@tenant AND w.id=@day;
SELECT 'TRACK_SAMPLES_UTC' AS section;
SELECT BIN_TO_UUID(location_session_id) AS session_id,device_event_id,source,accuracy_meters,quality_status,
 client_occurred_at,server_received_at,
 TIMESTAMPDIFF(MICROSECOND,client_occurred_at,server_received_at)/1000 AS upload_delay_ms,
 TIMESTAMPDIFF(MICROSECOND,LAG(client_occurred_at) OVER
 (PARTITION BY location_session_id ORDER BY client_occurred_at,device_event_id),client_occurred_at)/1000 AS sample_gap_ms,
 route_path IS NOT NULL AS has_route_path
FROM rigour_sales.sales_location_point WHERE tenant_id=@tenant AND work_day_id=@day
ORDER BY client_occurred_at,device_event_id;
SELECT 'TRACK_DUPLICATE_EVENTS_EXPECT_EMPTY' AS section;
SELECT BIN_TO_UUID(location_session_id) AS session_id,device_event_id,COUNT(*) AS copies
FROM rigour_sales.sales_location_point WHERE tenant_id=@tenant AND work_day_id=@day
GROUP BY location_session_id,device_event_id HAVING COUNT(*)>1;
SELECT 'SERVER_DISTANCE_CACHE_CHECK_FRESHNESS_WITH_TRACK_API' AS section;
SELECT source_version,business_date,distance_meters,tracked_minutes,gap_count,rejected_point_count,calculated_at
FROM rigour_sales.sales_fieldwork_day_metrics WHERE tenant_id=@tenant AND work_day_id=@day;
SELECT 'VISITS_AND_POLICY_SNAPSHOTS' AS section;
SELECT BIN_TO_UUID(v.id) AS capture_id,v.crm_visit_id,v.status,v.checked_in_at,v.checked_out_at,
 v.submitted_at,v.finalized_at,v.final_reason_code,v.version,v.crm_capture_revision,v.crm_last_enqueued_at,
 BIN_TO_UUID(p.id) AS policy_id,p.version_no,p.minimum_recording_seconds,p.maximum_clip_gap_seconds,
 p.required_photo_count,p.minimum_dwell_minutes,p.ai_asr_enabled,p.ai_relevance_enabled,p.capture_rules_json
FROM rigour_sales.sales_visit v JOIN rigour_sales.sales_visit_policy_version p
 ON p.tenant_id=v.tenant_id AND p.id=v.visit_policy_version_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY v.created_at,v.id;
SELECT 'RECORDING_TOTALS_SERVER_AUTHORITATIVE' AS section;
SELECT BIN_TO_UUID(s.visit_id) AS capture_id,s.status,s.verified_total_duration_ms,s.clip_count,
 s.maximum_observed_gap_ms,s.evidence_status,s.version,s.updated_at
FROM rigour_sales.sales_recording_session s JOIN rigour_sales.sales_visit v ON v.id=s.visit_id AND v.tenant_id=s.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day;
SELECT 'RECORDING_CLIPS_DO_NOT_SUM_OVERLAPPING_INTERVALS' AS section;
SELECT BIN_TO_UUID(s.visit_id) AS capture_id,BIN_TO_UUID(c.id) AS clip_id,c.client_clip_id,c.clip_index,
 c.client_duration_ms,c.verified_duration_ms,c.recorded_from,c.recorded_to,c.upload_status,c.verify_status,
 c.created_at,c.verified_at,a.status AS analysis_status,a.error_code AS analysis_error,a.updated_at AS analysis_updated_at
FROM rigour_sales.sales_recording_clip c JOIN rigour_sales.sales_recording_session s
 ON s.id=c.recording_session_id AND s.tenant_id=c.tenant_id
JOIN rigour_sales.sales_visit v ON v.id=s.visit_id AND v.tenant_id=s.tenant_id
LEFT JOIN rigour_sales.sales_recording_analysis a ON a.clip_id=c.id AND a.tenant_id=c.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY s.visit_id,c.clip_index;
SELECT 'DISCARDED_SHORT_CLIPS_NOT_VERIFIED_TIME' AS section;
SELECT BIN_TO_UUID(d.visit_id) AS capture_id,d.client_clip_id,d.client_duration_ms,
 d.recorded_from,d.recorded_to,d.discard_reason,d.disposition,d.created_at
FROM rigour_sales.sales_recording_discard d JOIN rigour_sales.sales_visit v ON v.id=d.visit_id AND v.tenant_id=d.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY d.created_at;
SELECT 'RECORDING_DUPLICATE_IDS_EXPECT_EMPTY' AS section;
SELECT BIN_TO_UUID(s.visit_id) AS capture_id,c.client_clip_id,COUNT(*) AS copies
FROM rigour_sales.sales_recording_clip c JOIN rigour_sales.sales_recording_session s
 ON s.id=c.recording_session_id AND s.tenant_id=c.tenant_id
JOIN rigour_sales.sales_visit v ON v.id=s.visit_id AND v.tenant_id=s.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day
GROUP BY s.visit_id,c.client_clip_id HAVING COUNT(*)>1;
SELECT 'PHOTOS_AND_MATERIALS' AS section;
SELECT BIN_TO_UUID(e.visit_id) AS capture_id,BIN_TO_UUID(e.id) AS evidence_id,e.client_evidence_id,
 e.evidence_type,e.evidence_role,e.capture_source,e.captured_at,e.server_received_at,
 e.object_size_bytes,e.evidence_status,e.created_at
FROM rigour_sales.sales_visit_evidence e JOIN rigour_sales.sales_visit v ON v.id=e.visit_id AND v.tenant_id=e.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY e.created_at;
SELECT 'EVIDENCE_DUPLICATE_IDS_EXPECT_EMPTY' AS section;
SELECT BIN_TO_UUID(e.visit_id) AS capture_id,e.client_evidence_id,COUNT(*) AS copies
FROM rigour_sales.sales_visit_evidence e JOIN rigour_sales.sales_visit v ON v.id=e.visit_id AND v.tenant_id=e.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day AND e.client_evidence_id IS NOT NULL
GROUP BY e.visit_id,e.client_evidence_id HAVING COUNT(*)>1;
SELECT 'VISIT_CHECKPOINTS' AS section;
SELECT BIN_TO_UUID(c.visit_id) AS capture_id,c.checkpoint_type,c.device_event_id,
 c.client_occurred_at,c.server_received_at,c.accuracy_meters,c.evidence_status
FROM rigour_sales.sales_visit_checkpoint c JOIN rigour_sales.sales_visit v ON v.id=c.visit_id AND v.tenant_id=c.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY c.created_at;
SELECT 'IDEMPOTENCY_SUCCESS_RECORDS_NOT_HTTP_ATTEMPT_COUNTS' AS section;
SELECT i.operation_type,SHA2(i.idempotency_key,256) AS key_hash,i.result_status,i.result_reference,
 i.response_code,i.created_at,i.updated_at
FROM rigour_sales.sales_idempotency_record i JOIN rigour_sales.sales_visit v
 ON i.tenant_id=v.tenant_id AND i.result_reference=BIN_TO_UUID(v.id)
WHERE v.tenant_id=@tenant AND v.work_day_id=@day ORDER BY i.created_at;
SELECT 'CRM_DELIVERY_OUTBOX' AS section;
SELECT BIN_TO_UUID(o.aggregate_id) AS capture_id,o.aggregate_version,o.event_type,o.publish_status,
 o.retry_count,o.occurred_at,o.next_retry_at,o.published_at
FROM rigour_sales.sales_outbox_event o JOIN rigour_sales.sales_visit v ON v.id=o.aggregate_id AND v.tenant_id=o.tenant_id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day AND o.event_type='CrmVisitEvidenceChanged'
ORDER BY o.occurred_at;
SELECT 'CRM_FINAL_VERIFICATION' AS section;
SELECT c.capture_ref,c.id AS crm_visit_id,c.status_code,c.verification_state,c.capture_revision,
 c.capture_synced_at,c.checked_out_at,c.submitted_at,c.qualified_at,c.reviewed_at,
 f.sync_status,f.applied_at
FROM rigour_sales.sales_visit v JOIN rigour_crm.crm_visit c
 ON c.id=v.crm_visit_id AND c.tenant_id COLLATE utf8mb4_general_ci=BIN_TO_UUID(v.tenant_id) COLLATE utf8mb4_general_ci
LEFT JOIN rigour_crm.crm_visit_fieldwork f ON f.tenant_id=c.tenant_id AND f.visit_id=c.id
WHERE v.tenant_id=@tenant AND v.work_day_id=@day;
COMMIT;
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-day', required=True, type=UUID)
    parser.add_argument('--stage', required=True, choices=['schema-smoke', 'before-offline', 'offline',
                        'after-network', 'after-submit', 'after-retry', 'final'])
    args = parser.parse_args()
    sql = evidence_sql(str(args.work_day))
    # DEV is fixed deliberately: there is no production target or arbitrary SQL option.
    command = """sudo -n docker exec -i scdp-beijing-business-mysql sh -c 'MYSQL_PWD="$(cat "$MYSQL_ROOT_PASSWORD_FILE")" exec mysql -uroot --default-character-set=utf8mb4 --batch'"""
    result = subprocess.run(['ssh', '-S', str(Path.home() / '.ssh/rigour-dev-152.sock'),
                             '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
                             'ubuntu@152.136.112.170', command],
                            input=sql, text=True, capture_output=True, timeout=90)
    if result.returncode:
        raise SystemExit('DEV evidence query failed; no successful evidence saved.\n' + result.stderr)
    if not result.stdout.startswith('scope_count\n1\n'):
        raise SystemExit('Work day not found uniquely in DEV; no evidence saved.')
    now = datetime.now(timezone.utc)
    directory = Path(__file__).resolve().parents[1] / 'outputs/fieldwork-dev' / str(args.work_day) / (
        now.strftime('%Y%m%dT%H%M%S%fZ') + '-' + args.stage)
    directory.mkdir(parents=True, mode=0o700)
    evidence = result.stdout.encode('utf-8')
    (directory / 'evidence.tsv').write_bytes(evidence)
    (directory / 'manifest.json').write_text(json.dumps({
        'environment': 'dev', 'host': '152.136.112.170', 'workDayId': str(args.work_day),
        'stage': args.stage, 'collectedAtUtc': now.isoformat(), 'databaseTimezone': 'UTC',
        'readOnlyConsistentSnapshot': True, 'deviceAcceptance': False,
        'evidenceSha256': hashlib.sha256(evidence).hexdigest(),
        'querySha256': hashlib.sha256(sql.encode('utf-8')).hexdigest(),
        'note': 'Database evidence only; correlate with device timeline and actual API responses.'
    }, ensure_ascii=False, indent=2) + '\n')
    print(directory)


if __name__ == '__main__':
    main()

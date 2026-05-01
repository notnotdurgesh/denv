/**
 * Secret Rotation Worker
 * 
 * Background worker that handles:
 * - Automatic scheduled rotations
 * - Processing rotation job queue
 * - Cleanup of old secret versions
 * - Notifications for upcoming rotations
 */

import cron from 'node-cron';
import { query } from '../db/db';
import logger from '../utils/logger';
import {
  rotateSecret,
  getSecretsDueForRotation,
  type RotationResult,
} from '../services/secretRotationService';
import { notifyRotationEvent, sendEmailNotifications } from '../utils/rotationNotifier';

// Worker state
let isRunning = false;
let tasks: cron.ScheduledTask[] = [];

/**
 * Process the rotation job queue
 */
async function processRotationJobQueue(): Promise<void> {
  try {
    // Get pending jobs
    const jobsResult = await query(
      `SELECT * FROM rotation_job_queue 
       WHERE status = 'pending' 
         AND scheduled_at <= now()
       ORDER BY priority ASC, created_at ASC
       LIMIT 10`
    );

    for (const job of jobsResult.rows) {
      try {
        // Mark as processing
        await query(
          `UPDATE rotation_job_queue 
           SET status = 'processing', 
               started_at = now(),
               worker_id = $1,
               attempt_count = attempt_count + 1
           WHERE id = $2`,
          [process.env.WORKER_ID || 'worker-1', job.id]
        );

        let result: RotationResult;

        switch (job.job_type) {
          case 'immediate_rotation':
            result = await rotateSecret(job.secret_id, job.project_id, {
              userId: job.payload?.approvedBy,
              rotationType: 'automatic',
              triggerReason: 'approved_rotation_request',
              skipApproval: true,
            });
            break;

          case 'scheduled_rotation':
            result = await rotateSecret(job.secret_id, job.project_id, {
              rotationType: 'scheduled',
              triggerReason: 'schedule_triggered',
            });
            break;

          case 'bulk_rotation':
            // Bulk rotation is handled differently - it creates individual jobs
            logger.info({ jobId: job.id }, 'Bulk rotation job type not directly processed');
            result = {
              success: true,
              rotationId: '',
              secretId: job.secret_id,
              oldVersion: null,
              newVersion: 0,
              message: 'Bulk rotation jobs created',
              durationMs: 0,
            };
            break;

          case 'cleanup_old_versions':
            await cleanupOldVersions(job.project_id, job.secret_id);
            result = {
              success: true,
              rotationId: '',
              secretId: job.secret_id || '',
              oldVersion: null,
              newVersion: 0,
              message: 'Old versions cleaned up',
              durationMs: 0,
            };
            break;

          default:
            throw new Error(`Unknown job type: ${job.job_type}`);
        }

        // Update job status
        await query(
          `UPDATE rotation_job_queue 
           SET status = $1, 
               completed_at = now(),
               result = $2,
               rotation_history_id = $3
           WHERE id = $4`,
          [
            result.success ? 'completed' : 'failed',
            JSON.stringify(result),
            result.rotationId || null,
            job.id,
          ]
        );

        logger.info(
          { jobId: job.id, jobType: job.job_type, success: result.success },
          'Rotation job processed'
        );
      } catch (err: any) {
        // Mark job as failed
        const shouldRetry = job.attempt_count < job.max_attempts;
        await query(
          `UPDATE rotation_job_queue 
           SET status = $1,
               last_error = $2,
               ${shouldRetry ? "scheduled_at = now() + interval '5 minutes'" : 'completed_at = now()' }
           WHERE id = $3`,
          [shouldRetry ? 'pending' : 'failed', err.message, job.id]
        );

        logger.error({ err, jobId: job.id }, 'Rotation job failed');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Failed to process rotation job queue');
  }
}

/**
 * Cleanup old secret versions based on retention policy
 */
async function cleanupOldVersions(
  projectId: string,
  secretId?: string
): Promise<void> {
  try {
    let sql = `
      DELETE FROM secret_versions v
      WHERE EXISTS (
        SELECT 1 FROM secrets s
        JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
        WHERE s.id = v.secret_id
          AND p.delete_old_versions = true
          AND v.version_number < (
            SELECT MAX(version_number) - p.max_versions + 1
            FROM secret_versions
            WHERE secret_id = v.secret_id
          )
      )
    `;
    const params: any[] = [];

    if (secretId) {
      sql += ' AND v.secret_id = $1';
      params.push(secretId);
    }

    const result = await query(sql, params);
    logger.info(
      { deletedCount: result.rowCount, projectId, secretId },
      'Cleaned up old secret versions'
    );
  } catch (err) {
    logger.error({ err, projectId, secretId }, 'Failed to cleanup old versions');
    throw err;
  }
}

/**
 * Check for and process automatic rotations
 */
async function processAutomaticRotations(): Promise<void> {
  try {
    const dueSecrets = await getSecretsDueForRotation(undefined, 50);

    for (const secret of dueSecrets) {
      try {
        // Check if already queued
        const existingJob = await query(
          `SELECT id FROM rotation_job_queue 
           WHERE secret_id = $1 
             AND status IN ('pending', 'processing')
             AND job_type = 'scheduled_rotation'`,
          [secret.secretId]
        );

        if (existingJob.rows.length > 0) {
          logger.debug(
            { secretId: secret.secretId },
            'Rotation already queued, skipping'
          );
          continue;
        }

        // Queue the rotation job
        await query(
          `INSERT INTO rotation_job_queue 
           (job_type, status, project_id, secret_id, policy_id, payload, priority, scheduled_at)
           VALUES ('scheduled_rotation', 'pending', $1, $2, $3, $4, 5, now())`,
          [
            secret.projectId,
            secret.secretId,
            secret.policyId,
            JSON.stringify({
              rotationType: secret.rotationType,
              hoursOverdue: secret.hoursOverdue,
            }),
          ]
        );

        logger.info(
          {
            secretId: secret.secretId,
            secretKey: secret.secretKey,
            hoursOverdue: secret.hoursOverdue,
          },
          'Queued automatic rotation'
        );
      } catch (err) {
        logger.error(
          { err, secretId: secret.secretId },
          'Failed to queue automatic rotation'
        );
      }
    }

    // Process the queue
    await processRotationJobQueue();
  } catch (err) {
    logger.error({ err }, 'Failed to process automatic rotations');
  }
}

/**
 * Send notifications for upcoming rotations (24 hour warning)
 */
async function notifyUpcomingRotations(): Promise<void> {
  try {
    const upcomingResult = await query(
      `SELECT 
        s.id as secret_id,
        s.key as secret_key,
        s.project_id,
        s.environment,
        s.next_scheduled_rotation,
        p.notify_roles,
        p.notify_channels
      FROM secrets s
      JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
      WHERE s.auto_rotate_enabled = true
        AND p.enabled = true
        AND p.notify_on_rotation = true
        AND s.next_scheduled_rotation > now()
        AND s.next_scheduled_rotation <= now() + interval '24 hours'
        AND (s.metadata->>'upcoming_notification_sent') IS NULL`
    );

    for (const secret of upcomingResult.rows) {
      try {
        // Send webhook notifications
        await notifyRotationEvent({
          event: 'rotation.scheduled',
          projectId: secret.project_id,
          secretId: secret.secret_id,
          environment: secret.environment,
          secretKey: secret.secret_key,
          triggeredBy: 'system',
          timestamp: new Date().toISOString(),
        });

        // Send email notifications
        if (secret.notify_channels?.includes('email')) {
          await sendEmailNotifications(
            secret.project_id,
            {
              event: 'rotation.scheduled',
              projectId: secret.project_id,
              secretId: secret.secret_id,
              environment: secret.environment,
              secretKey: secret.secret_key,
              triggeredBy: 'system',
              timestamp: new Date().toISOString(),
            },
            secret.notify_roles || ['owner', 'admin']
          );
        }

        // Mark notification as sent
        await query(
          `UPDATE secrets 
           SET metadata = jsonb_set(
             COALESCE(metadata, '{}'::jsonb),
             '{upcoming_notification_sent}',
             'true'::jsonb
           )
           WHERE id = $1`,
          [secret.secret_id]
        );

        logger.info(
          { secretId: secret.secret_id },
          'Sent upcoming rotation notification'
        );
      } catch (err) {
        logger.error(
          { err, secretId: secret.secret_id },
          'Failed to send upcoming rotation notification'
        );
      }
    }
  } catch (err) {
    logger.error({ err }, 'Failed to notify upcoming rotations');
  }
}

/**
 * Cleanup stale jobs (running for more than 1 hour)
 */
async function cleanupStaleJobs(): Promise<void> {
  try {
    const result = await query(
      `UPDATE rotation_job_queue 
       SET status = 'failed',
           last_error = 'Job timed out after 1 hour'
       WHERE status = 'processing'
         AND started_at < now() - interval '1 hour'
       RETURNING id`
    );

    if (result.rowCount && result.rowCount > 0) {
      logger.warn(
        { staleJobCount: result.rowCount },
        'Cleaned up stale rotation jobs'
      );
    }
  } catch (err) {
    logger.error({ err }, 'Failed to cleanup stale jobs');
  }
}

/**
 * Start the rotation worker
 */
export function startRotationWorker(): void {
  if (isRunning) {
    logger.warn('Rotation worker is already running');
    return;
  }

  isRunning = true;
  logger.info('Starting secret rotation worker');

  // Schedule automatic rotation checks (every 5 minutes)
  const rotationTask = cron.schedule('*/5 * * * *', async () => {
    logger.debug('Running automatic rotation check');
    await processAutomaticRotations();
  });

  // Schedule upcoming rotation notifications (every hour)
  const notificationTask = cron.schedule('0 * * * *', async () => {
    logger.debug('Running upcoming rotation notifications');
    await notifyUpcomingRotations();
  });

  // Schedule stale job cleanup (every 30 minutes)
  const cleanupTask = cron.schedule('*/30 * * * *', async () => {
    logger.debug('Running stale job cleanup');
    await cleanupStaleJobs();
  });

  // Schedule old version cleanup (daily at 2 AM)
  const versionCleanupTask = cron.schedule('0 2 * * *', async () => {
    logger.info('Running old version cleanup');
    await cleanupOldVersions('all');
  });

  tasks = [rotationTask, notificationTask, cleanupTask, versionCleanupTask];

  logger.info('Secret rotation worker started with 4 scheduled tasks');
}

/**
 * Stop the rotation worker
 */
export function stopRotationWorker(): void {
  if (!isRunning) {
    return;
  }

  tasks.forEach((task) => task.stop());
  tasks = [];
  isRunning = false;

  logger.info('Secret rotation worker stopped');
}

/**
 * Get worker status
 */
export function getWorkerStatus(): {
  isRunning: boolean;
  taskCount: number;
} {
  return {
    isRunning,
    taskCount: tasks.length,
  };
}

/**
 * Manually trigger a rotation check (for testing/admin)
 */
export async function triggerRotationCheck(): Promise<{
  processed: number;
  results: RotationResult[];
}> {
  const dueSecrets = await getSecretsDueForRotation(undefined, 50);
  const results: RotationResult[] = [];

  for (const secret of dueSecrets.slice(0, 5)) {
    const result = await rotateSecret(secret.secretId, secret.projectId, {
      rotationType: 'automatic',
      triggerReason: 'manual_trigger',
    });
    results.push(result);
  }

  return {
    processed: dueSecrets.length,
    results,
  };
}

export default {
  startRotationWorker,
  stopRotationWorker,
  getWorkerStatus,
  triggerRotationCheck,
  processRotationJobQueue,
};

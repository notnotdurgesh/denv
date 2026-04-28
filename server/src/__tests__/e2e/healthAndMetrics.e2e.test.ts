import request from 'supertest';
import app from '../../app';
import {
  initTestDb,
  initTestRedis,
  cleanupTestDb,
  cleanupTestRedis,
  closeTestConnections,
  createTestUser,
  createTestSession,
  createTestOrganization,
  createTestProject,
  authHeaders,
  assertSuccess,
  assertUnauthorized,
  assertNotFound,
} from './setup';
import { query } from '../../db/db';

describe('Health & Metrics Endpoints Tests', () => {
  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('GET /health', () => {
    it('should return 200 for liveness probe', async () => {
      const response = await request(app).get('/health');
      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('status');
    });
  });

  describe('GET /health/live', () => {
    it('should return 200 for liveness probe', async () => {
      const response = await request(app).get('/health/live');
      expect(response.status).toBe(200);
    });
  });

  describe('GET /health/ready', () => {
    it('should return 200 when ready', async () => {
      const response = await request(app).get('/health/ready');
      expect(response.status).toBe(200);
    });
  });

  describe('GET /health/full', () => {
    it('should return full health status', async () => {
      const response = await request(app).get('/health/full');
      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('checks');
    });
  });

  describe('GET /metrics', () => {
    it('should return metrics in Prometheus format', async () => {
      const response = await request(app).get('/metrics');
      expect(response.status).toBe(200);
      expect(response.text).toContain('http_requests_total');
    });
  });

  describe('GET /metrics/health', () => {
    it('should return health metrics', async () => {
      const response = await request(app).get('/metrics/health');
      expect(response.status).toBe(200);
    });
  });

  describe('GET /metrics/error-rate', () => {
    it('should return error rate metrics', async () => {
      const response = await request(app).get('/metrics/error-rate');
      expect(response.status).toBe(200);
    });
  });

  describe('Health endpoints security', () => {
    it('should not require auth for health checks', async () => {
      const endpoints = ['/health', '/health/live', '/health/ready', '/health/full'];
      
      for (const endpoint of endpoints) {
        const response = await request(app).get(endpoint);
        expect([200, 503]).toContain(response.status);
      }
    });

    it('should not require auth for metrics', async () => {
      const endpoints = ['/metrics', '/metrics/health', '/metrics/error-rate'];
      
      for (const endpoint of endpoints) {
        const response = await request(app).get(endpoint);
        expect(response.status).toBe(200);
      }
    });
  });

  describe('Health under load', () => {
    it('should handle many rapid requests', async () => {
      const promises = Array(100).fill(null).map(() =>
        request(app).get('/health')
      );
      
      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(100);
    });
  });

  describe('Metrics pagination', () => {
    it('should handle many metric requests concurrently', async () => {
      const promises = Array(50).fill(null).map(() =>
        request(app).get('/metrics')
      );
      
      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(50);
    });
  });
});
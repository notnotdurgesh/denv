import { Router } from 'express';
import { register, login, logout, me, setupStatus, verifyMfaLogin, setupMfa, verifyMfaSetup, disableMfa, getPrivateKey, completeOnboarding, generateMfaBackupCodes, verifyMfaBackupCode } from '../controllers/authController';
import { requireAuth } from '../middleware/authMiddleware';

const router = Router();

router.get('/setup-status', setupStatus);
router.post('/register', register);
router.post('/login', login);
router.post('/login/mfa', verifyMfaLogin);
router.post('/logout', logout);
router.get('/me', requireAuth, me);
router.get('/key', requireAuth, getPrivateKey);

router.post('/mfa/setup', requireAuth, setupMfa);
router.post('/mfa/verify', requireAuth, verifyMfaSetup);
router.post('/mfa/disable', requireAuth, disableMfa);
router.post('/mfa/backup-codes/generate', requireAuth, generateMfaBackupCodes);
router.post('/mfa/backup-codes/verify', verifyMfaBackupCode);

router.post('/onboarding/complete', requireAuth, completeOnboarding);

export default router;

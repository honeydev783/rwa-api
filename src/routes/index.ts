import { Router } from 'express';
import tokensRoutes  from './tokens';
import nodesRoutes from './nodes';
import transactionsRoutes from './transactions';
const router = Router();
router.use('/tokens', tokensRoutes);
router.use('/nodes', nodesRoutes);
router.use('/transactions', transactionsRoutes);
export default router;

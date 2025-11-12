import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

const router = Router();

// ✅ GET all tokens
router.get('/bep20/token/list/v4', (_req: Request, res: Response) => {
  try {
    const filePath = path.join(__dirname, '../data/tokens.json');
    const jsonData = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(jsonData);
    res.json(data);
  } catch (error) {
    console.error(error);
    res.status(500).json({ msg: '读取失败', code: 1, ok: false });
  }
});

// ✅ GET single token by address
router.get('/:tokenAddress', (req: Request, res: Response) => {
  try {
    const { tokenAddress } = req.params;
    const filePath = path.join(__dirname, '../data/tokens.json');
    const jsonData = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(jsonData);

    const token = data.data.find(
      (t: any) => t.tokenAddress.toLowerCase() === tokenAddress.toLowerCase()
    );

    if (!token) {
      return res.status(404).json({ msg: '未找到Token', code: 404, ok: false });
    }

    res.json({ msg: '请求成功', code: 0, data: token, ok: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ msg: '读取失败', code: 1, ok: false });
  }
});

export default router;

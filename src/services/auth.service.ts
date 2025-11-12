import prisma from '../prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import dotenv from 'dotenv';
dotenv.config();
const JWT_SECRET = process.env.JWT_SECRET || 'secret';

export async function register({ email, password, name }:{email:string,password:string,name?:string}) {
  const existing = await prisma.user.findUnique({ where: { email }});
  if (existing) throw Object.assign(new Error('Email already in use'), { status: 400 });

  const hashed = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: { email, password: hashed, name }
  });
  return user;
}

export async function login({ email, password }:{email:string,password:string}) {
  const user = await prisma.user.findUnique({ where: { email }});
  if (!user) throw Object.assign(new Error('Invalid credentials'), { status: 401 });
  const ok = await bcrypt.compare(password, user.password);
  if (!ok) throw Object.assign(new Error('Invalid credentials'), { status: 401 });

  const token = jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, { expiresIn: '7d' });
  return token;
}
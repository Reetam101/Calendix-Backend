import { Request } from 'express';
import { Role } from '../enums/role.enum';

export type AuthUser = {
  userId: string;
  email: string;
  role: Role;
  displayName: string;
};

export type AuthenticatedRequest = Request & {
  user?: AuthUser;
};

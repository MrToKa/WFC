declare global {
  namespace Express {
    interface Request {
      userId?: string;
      userEmail?: string;
      loginId?: string;
      loginExpiresAt?: number;
      isAdmin?: boolean;
      canEditProject?: boolean;
      projectGrant?: import('../authorization/policy.js').ProjectAuthority & {
        readonly userId: string;
        readonly permission: import('../authorization/policy.js').ProjectPermission;
      };
      role?: import('../models/user.js').UserRole;
    }
  }
}

export {};

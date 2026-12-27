import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements, userAc } from "better-auth/plugins/admin/access";

export const statement = {
	...defaultStatements,
	collections: ["view"],
} as const;

export const ac = createAccessControl(statement);

export const userRole = ac.newRole({
	...userAc.statements,
	collections: [],
});

export const blessedRole = ac.newRole({
	...userAc.statements,
	collections: ["view"],
});

export const adminRole = ac.newRole({
	...adminAc.statements,
	collections: ["view"],
});

export const roles = {
	user: userRole,
	blessed: blessedRole,
	admin: adminRole,
} as const;

export type AppRole = keyof typeof roles;

export const APP_ROLES = ["user", "blessed", "admin"] as const satisfies readonly AppRole[];

type PermissionRequest = {
	[K in keyof typeof statement]?: (typeof statement)[K][number][];
};

export function parseRoles(role?: string | null): string[] {
	if (!role) return ["user"];
	const parsed = role
		.split(",")
		.map((r) => (r.trim() === "collector" ? "blessed" : r.trim()))
		.filter(Boolean);
	return parsed.length > 0 ? parsed : ["user"];
}

export function hasRolePermission(
	role: string | null | undefined,
	permissions: PermissionRequest,
): boolean {
	for (const roleName of parseRoles(role)) {
		if (Object.hasOwn(roles, roleName)) {
			const result = roles[roleName as AppRole].authorize(permissions);
			if (result.success) return true;
		}
	}
	return false;
}

export function isAdminRole(role?: string | null): boolean {
	return parseRoles(role).includes("admin");
}

export function canAccessCollections(role?: string | null): boolean {
	return hasRolePermission(role, { collections: ["view"] });
}

export function getPrimaryRole(role?: string | null): AppRole {
	if (isAdminRole(role)) return "admin";
	if (canAccessCollections(role)) return "blessed";
	return "user";
}

export function getDefaultRouteForRole(role?: string | null): "/" | "/upload" {
	return canAccessCollections(role) ? "/" : "/upload";
}

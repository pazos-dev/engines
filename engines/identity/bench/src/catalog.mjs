// El catalogo y las plantillas de rol que usa el bench. Son datos del host, no del motor: el
// catalogo lo registra quien embebe identity (D28) y aca se elige uno representativo con claves de
// varios modulos para medir la resolucion de permisos con una union no trivial.
export const PASSWORD = "correct horse battery staple";

export const PERMISSION_KEYS = [
  "inventory.stock.read",
  "inventory.stock.write",
  "inventory.stock.transfer",
  "inventory.report.read",
  "contability.entry.read",
  "contability.entry.write",
  "contability.report.read",
  "identity.company.read",
  "identity.company.write",
  "identity.member.read",
  "identity.member.write",
  "identity.role.write",
  "identity.settings.write",
];

export const ADMIN_KEYS = PERMISSION_KEYS.filter((key) => key !== "identity.settings.write");

export const MEMBER_KEYS = [
  "inventory.stock.read",
  "inventory.stock.write",
  "inventory.report.read",
  "contability.entry.read",
  "identity.company.read",
  "identity.member.read",
];

export const ROLE_SEEDS = [
  { name: "Owner", isSystem: true, isOwner: true, permissionKeys: PERMISSION_KEYS },
  { name: "Admin", isSystem: true, permissionKeys: ADMIN_KEYS },
  { name: "Member", permissionKeys: MEMBER_KEYS },
];

export const CATALOG_DEFINITIONS = PERMISSION_KEYS.map((key) => ({
  key,
  disableable: key !== "identity.company.read",
}));

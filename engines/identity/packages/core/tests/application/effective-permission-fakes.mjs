/**
 * Lector agregado de permisos en memoria (S12/T15).
 *
 * Guarda la proyeccion tal como la devolveria el adaptador SQL: membresia, union cruda de claves de
 * roles y claves efectivas ya sin retiradas ni desactivadas. Se puede reemplazar una entrada entre
 * requests para probar que un scope nuevo ve el cambio y uno viejo no lo reutiliza.
 */
export function createEffectivePermissionReader() {
  const byKey = new Map();
  const calls = { findByCompanyAndUser: 0 };
  const lastQuery = { findByCompanyAndUser: undefined };
  const keyOf = (companyId, userId) => `${companyId}/${userId}`;

  return {
    calls,
    lastQuery,
    put({ membership, rolePermissionKeys = [], effectivePermissionKeys = [] }) {
      byKey.set(keyOf(membership.companyId.value, membership.userId.value), {
        membership,
        rolePermissionKeys: [...rolePermissionKeys],
        effectivePermissionKeys: [...effectivePermissionKeys],
      });
    },
    remove(companyId, userId) {
      byKey.delete(keyOf(companyId, userId));
    },
    async findByCompanyAndUser(companyId, userId) {
      calls.findByCompanyAndUser += 1;
      lastQuery.findByCompanyAndUser = {
        companyId: companyId.value,
        userId: userId.value,
      };

      return byKey.get(keyOf(companyId.value, userId.value)) ?? null;
    },
  };
}

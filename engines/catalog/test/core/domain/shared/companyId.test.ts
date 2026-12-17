import { describe, expect, it } from "vitest";

import CompanyId, { InvalidCompanyIdError } from "../../../../src/core/domain/shared/companyId.js";

/** Captura el rechazo: los casos distinguen la clase y el código del error. */
const rejectionOf = async (operation: () => unknown): Promise<unknown> => {
  try {
    await operation();
  } catch (error) {
    return error;
  }

  throw new Error("se esperaba un rechazo");
};

describe("CompanyId", () => {
  it("recorta los espacios de los bordes", () => {
    const company = new CompanyId("  acme ");

    expect(company.value).toBe("acme");
    expect(company.toString()).toBe("acme");
  });

  it("compara dos identificadores por su valor recortado", () => {
    const company = new CompanyId("acme");

    expect(company.equals(new CompanyId(" acme "))).toBe(true);
    expect(company.equals(new CompanyId("otra"))).toBe(false);
  });

  it("queda congelado: dos cargas del mismo id no se pueden separar", () => {
    const company = new CompanyId("acme");

    expect(Object.isFrozen(company)).toBe(true);
    expect(() => {
      (company as { value: string }).value = "otra";
    }).toThrow(TypeError);
    expect(company.value).toBe("acme");
  });

  it.each([[""], ["   "], ["\t\n"]])("rechaza el identificador vacío %j", async (value) => {
    const error = await rejectionOf(() => new CompanyId(value));

    expect(error).toBeInstanceOf(InvalidCompanyIdError);
    expect((error as { code?: string }).code).toBe("COMPANY_ID_INVALID");
  });

  it("rechaza un valor que no es texto", async () => {
    const error = await rejectionOf(() => new CompanyId(42 as unknown as string));

    expect(error).toBeInstanceOf(InvalidCompanyIdError);
    expect((error as { code?: string }).code).toBe("COMPANY_ID_INVALID");
  });
});

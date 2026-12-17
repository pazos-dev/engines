import { describe, expect, it } from "vitest";

import {
  decodeServiceCursor,
  encodeServiceCursor,
} from "../../../../src/core/application/service/serviceCursor.js";

/** Un cursor envuelto tal como lo emitiría el motor, para probar el rechazo. */
const encoded = (payload: unknown): string => encodeURIComponent(JSON.stringify(payload));

describe("serviceCursor", () => {
  it("devuelve la misma posición que se codificó", () => {
    const position = {
      nameFolded: 'reparación de "pantalla" 100% a01',
      id: "s-1",
    };

    expect(decodeServiceCursor(encodeServiceCursor(position))).toEqual(position);
  });

  it("conserva nombres con acentos, comillas, porcentaje y espacios", () => {
    const position = { nameFolded: "cambio de pin e/ carga 10 % ñ", id: "srv-42" };

    expect(decodeServiceCursor(encodeServiceCursor(position))).toEqual(position);
  });

  it("devuelve null cuando el string no envuelve una posición", () => {
    expect(decodeServiceCursor("no-es-un-cursor")).toBeNull();
    expect(decodeServiceCursor("")).toBeNull();
    expect(decodeServiceCursor(encoded(null))).toBeNull();
    expect(decodeServiceCursor(encoded([]))).toBeNull();
    expect(decodeServiceCursor(encoded([1, "x"]))).toBeNull();
    expect(decodeServiceCursor(encoded(["x"]))).toBeNull();
    expect(decodeServiceCursor(encoded(["x", "y", "z"]))).toBeNull();
    expect(decodeServiceCursor(encoded(["x", 1]))).toBeNull();
    expect(decodeServiceCursor(encoded({ nameFolded: "x", id: "y" }))).toBeNull();
  });

  it("devuelve null cuando la URI está malformada o el JSON es inválido", () => {
    expect(decodeServiceCursor("%E0%A4%A")).toBeNull();
    expect(decodeServiceCursor("{no-json")).toBeNull();
    expect(decodeServiceCursor(encodeURIComponent("[no-json]"))).toBeNull();
  });
});

// Una sola configuracion de formato para los tres motores. Vive en la raiz porque un motor no puede
// tener un estandar mas laxo: `engines/catalog` era el unico con formatter y medía contra los defaults
// de Prettier, porque un `prettier.config.mjs` dentro de `config/` no se descubre solo.
//
// Los docs en Markdown no se formatean: la prosa se escribe a mano y re-wrappearla agranda el diff sin
// aportar nada. Los scripts de la raiz pasan globs de codigo, no `--check .`.
export default {
  semi: true,
  singleQuote: false,
  trailingComma: "all",
  printWidth: 100,
  tabWidth: 2,
};

export interface Token {
  type: string;
  alias?: string | string[];
  content: string | Token | Array<string | Token>;
}

declare const prism: {
  languages: Record<string, object>;
  tokenize(text: string, grammar: object): Array<string | Token>;
};
export default prism;

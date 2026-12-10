export function ownerOnly<T>(handler: (input: unknown) => T) {
  return (
    input: unknown,
    context: { experimental_caller?: { kind: string } },
  ) => {
    if (context?.experimental_caller?.kind !== "client")
      throw new Error("Доступно только владельцу календаря");
    return handler(input);
  };
}

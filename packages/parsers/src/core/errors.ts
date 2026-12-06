/** Страница не является карточкой товара (категория, коллекция, служебная). */
export class ParseProductError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseProductError";
  }
}

import type { MetadataRoute } from "next";

/**
 * ВРЕМЕННО (обкатка): дашборд закрыт мастер-паролем, индексация запрещена.
 *
 * При релизе публичных SEO-страниц:
 *   1. Заменить rules на { userAgent: "*", allow: "/" };
 *   2. Добавить sitemap: "https://<домен>/sitemap.xml";
 *   3. Сузить middleware до приватных разделов (/dashboard, /products)
 *      или удалить проверку для публичных страниц.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: "/",
    },
  };
}

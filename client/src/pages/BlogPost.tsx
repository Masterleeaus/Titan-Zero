/**
 * ============================================================
 * © 2025 Titan Zero Private Limited
 * Original Author: BTPL Engineering Team
 * Website: https://diploy.in
 * Contact: cs@diploy.in
 *
 * Licensed under the MIT License. See the LICENSE file at the repository root.
 * Copyright (c) Titan Zero.
 * ============================================================
 */
import { useEffect } from "react";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Calendar,
  Share2,
  Bookmark,
  User,
} from "lucide-react";
import { Link, useParams, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { SEOHead } from "@/components/landing/SEOHead";
import { Navbar } from "@/components/landing/Navbar";
import { Footer } from "@/components/landing/Footer";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useBranding } from "@/components/BrandingProvider";
import { useSeoSettings } from "@/hooks/useSeoSettings";

import { cleaningArticles as allArticles, type CleaningArticle as Article } from "@/lib/cleaningArticles";

function getRelatedArticles(currentSlug: string, count: number = 3): Article[] {
  const currentArticle = allArticles.find((a) => a.slug === currentSlug);
  if (!currentArticle) return allArticles.slice(0, count);

  return allArticles
    .filter((a) => a.slug !== currentSlug)
    .sort((a, b) => {
      const aMatch = a.category === currentArticle.category ? 1 : 0;
      const bMatch = b.category === currentArticle.category ? 1 : 0;
      return bMatch - aMatch;
    })
    .slice(0, count);
}

export default function BlogPost() {
  const { branding } = useBranding();
  const { data: seoSettings } = useSeoSettings();
  const { t } = useTranslation();
  const { slug } = useParams<{ slug: string }>();
  const [, setLocation] = useLocation();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [slug]);

  const article = allArticles.find((a) => a.slug === slug);
  const relatedArticles = getRelatedArticles(slug || "", 3);

  if (!article) {
    return (
      <>
        <SEOHead
          title={t("landing.blogPost.notFound.title")}
          description={t("landing.blogPost.notFound.description")}
          canonicalUrl={seoSettings?.canonicalBaseUrl ? `${seoSettings.canonicalBaseUrl}/blog` : undefined}
          ogImage={seoSettings?.defaultOgImage || undefined}
          ogSiteName={branding.app_name}
          twitterSite={seoSettings?.twitterHandle || undefined}
          twitterCreator={seoSettings?.twitterHandle || undefined}
          googleVerification={seoSettings?.googleVerification || undefined}
          bingVerification={seoSettings?.bingVerification || undefined}
          facebookAppId={seoSettings?.facebookAppId || undefined}
          structuredDataOrg={seoSettings?.structuredDataOrg}
          noIndex={true}
        />
        <Navbar />
        <main className="dark min-h-screen bg-[#0B0D10] pt-16 text-[#F0F3F6] flex items-center justify-center">
          <div className="text-center space-y-4">
            <h1 className="text-2xl font-bold">{t("landing.blogPost.notFound.title")}</h1>
            <p className="text-muted-foreground">
              {t("landing.blogPost.notFound.message")}
            </p>
            <Button onClick={() => setLocation("/blog")} data-testid="button-back-to-blog">
              {t("landing.blogPost.backToBlog")}
            </Button>
          </div>
        </main>
        <Footer />
      </>
    );
  }

  return (
    <>
      <SEOHead
        title={article.title}
        description={article.excerpt}
        canonicalUrl={seoSettings?.canonicalBaseUrl ? `${seoSettings.canonicalBaseUrl}/blog/${slug}` : undefined}
        ogImage={seoSettings?.defaultOgImage || undefined}
        keywords={[
          article.category,
          "cleaning business training",
          "cleaning business operations",
          "cleaning service expansion",
        ]}
        ogType="article"
        ogSiteName={branding.app_name}
        twitterSite={seoSettings?.twitterHandle || undefined}
        twitterCreator={seoSettings?.twitterHandle || undefined}
        googleVerification={seoSettings?.googleVerification || undefined}
        bingVerification={seoSettings?.bingVerification || undefined}
        facebookAppId={seoSettings?.facebookAppId || undefined}
        structuredDataOrg={seoSettings?.structuredDataOrg}
      />

      <Navbar />

      <main className="dark min-h-screen bg-[#0B0D10] pt-16 text-[#F0F3F6]" data-testid="page-blog-post">
        <article>
          <header
            className="py-12 md:py-16 relative overflow-hidden"
            data-testid="section-article-header"
          >
            <div className="absolute inset-0 bg-gradient-to-br from-slate-100/50 via-transparent to-slate-200/30 dark:from-slate-900/50 dark:via-transparent dark:to-slate-800/30" />
            <div
              className={`absolute top-0 right-0 w-1/2 h-full bg-gradient-to-br ${article.gradient} opacity-10 blur-3xl`}
            />

            <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 relative">
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6 }}
                className="space-y-6"
              >
                <Link href="/blog">
                  <Button
                    variant="ghost"
                    className="pl-0 hover:pl-2 transition-all group"
                    data-testid="link-back-to-blog"
                  >
                    <ArrowLeft className="mr-2 h-4 w-4 group-hover:-translate-x-1 transition-transform" />
                    {t("landing.blogPost.backToBlog")}
                  </Button>
                </Link>

                <Badge
                  className={`${article.categoryColor} border-0`}
                  data-testid="badge-article-category"
                >
                  {article.category}
                </Badge>

                <h1
                  className="text-3xl md:text-4xl lg:text-5xl font-bold tracking-tight leading-tight"
                  data-testid="heading-article-title"
                >
                  {article.title}
                </h1>

                <p
                  className="text-xl text-muted-foreground leading-relaxed"
                  data-testid="text-article-excerpt"
                >
                  {article.excerpt}
                </p>

                <div
                  className="flex flex-wrap items-center gap-6 pt-4"
                  data-testid="article-meta"
                >
                  <div className="flex items-center gap-3">
                    <Avatar className="h-10 w-10">
                      <AvatarFallback className="bg-slate-200 dark:bg-slate-700">
                        <User className="h-5 w-5" />
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <p
                        className="font-medium text-sm"
                        data-testid="text-author-name"
                      >
                        {article.author}
                      </p>
                      <p
                        className="text-xs text-muted-foreground"
                        data-testid="text-author-role"
                      >
                        {article.authorRole}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 text-sm text-muted-foreground">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="h-4 w-4" />
                      <span data-testid="text-article-date">{article.date}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Clock className="h-4 w-4" />
                      <span data-testid="text-article-readtime">
                        {article.readTime}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 ml-auto">
                    <Button
                      variant="ghost"
                      size="icon"
                      data-testid="button-share"
                      aria-label={t("landing.blogPost.shareArticle")}
                    >
                      <Share2 className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      data-testid="button-bookmark"
                      aria-label={t("landing.blogPost.bookmarkArticle")}
                    >
                      <Bookmark className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </motion.div>
            </div>
          </header>

          {article.image && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.15 }}
              className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 -mt-4 mb-8"
              data-testid="section-article-image"
            >
              <div className="rounded-xl overflow-hidden shadow-lg">
                <img
                  src={article.image}
                  alt={article.title}
                  className="w-full h-64 md:h-80 lg:h-96 object-cover"
                  data-testid="img-article-featured"
                />
              </div>
            </motion.div>
          )}

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.2 }}
            className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12"
            data-testid="section-article-content"
          >
            <div className="prose prose-lg dark:prose-invert max-w-none prose-headings:font-bold prose-headings:tracking-tight prose-h2:text-2xl prose-h2:mt-12 prose-h2:mb-4 prose-h3:text-xl prose-h3:mt-8 prose-h3:mb-3 prose-p:text-muted-foreground prose-p:leading-relaxed prose-li:text-muted-foreground prose-strong:text-foreground">
              {article.content.split("\n").map((paragraph, index) => {
                const trimmed = paragraph.trim();
                if (!trimmed) return null;

                if (trimmed.startsWith("## ")) {
                  return (
                    <h2 key={index} className="text-foreground">
                      {trimmed.replace("## ", "")}
                    </h2>
                  );
                }
                if (trimmed.startsWith("### ")) {
                  return (
                    <h3 key={index} className="text-foreground">
                      {trimmed.replace("### ", "")}
                    </h3>
                  );
                }
                if (trimmed.startsWith("- **")) {
                  const match = trimmed.match(/- \*\*(.+?)\*\*:?\s*(.*)/);
                  if (match) {
                    return (
                      <li key={index}>
                        <strong>{match[1]}</strong>
                        {match[2] && `: ${match[2]}`}
                      </li>
                    );
                  }
                }
                if (trimmed.startsWith("- ")) {
                  return <li key={index}>{trimmed.replace("- ", "")}</li>;
                }
                if (trimmed.match(/^\d+\.\s/)) {
                  return <li key={index}>{trimmed.replace(/^\d+\.\s/, "")}</li>;
                }
                if (trimmed.startsWith("**") && trimmed.endsWith("**")) {
                  return (
                    <p key={index}>
                      <strong>{trimmed.replace(/\*\*/g, "")}</strong>
                    </p>
                  );
                }

                return <p key={index}>{trimmed}</p>;
              })}
            </div>
          </motion.div>
        </article>

        <section
          className="py-16 md:py-24 bg-muted/30"
          data-testid="section-related-articles"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.6 }}
              className="text-center mb-12"
            >
              <h2
                className="text-3xl md:text-4xl font-bold"
                data-testid="heading-related-articles"
              >
                {t("landing.blogPost.relatedArticles.title")}
              </h2>
              <p className="text-muted-foreground mt-4">
                {t("landing.blogPost.relatedArticles.subtitle")}
              </p>
            </motion.div>

            <div
              className="grid grid-cols-1 md:grid-cols-3 gap-8"
              data-testid="grid-related-articles"
            >
              {relatedArticles.map((relatedArticle, index) => (
                <motion.div
                  key={relatedArticle.id}
                  initial={{ opacity: 0, y: 20 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.6, delay: index * 0.1 }}
                  data-testid={`card-related-${relatedArticle.slug}`}
                >
                  <Link href={`/blog/${relatedArticle.slug}`}>
                    <Card className="rounded-3xl overflow-hidden hover-elevate transition-all h-full group cursor-pointer">
                      <div className="relative aspect-video overflow-hidden">
                        <div
                          className={`absolute inset-0 bg-gradient-to-br ${relatedArticle.gradient} opacity-90`}
                        />
                        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_40%,rgba(255,255,255,0.2),transparent_50%)]" />
                        <Badge
                          className={`absolute top-4 left-4 ${relatedArticle.categoryColor} border-0 shadow-lg`}
                        >
                          {relatedArticle.category}
                        </Badge>
                      </div>

                      <div className="p-6 space-y-3">
                        <h3 className="text-lg font-bold line-clamp-2 group-hover:text-primary transition-colors">
                          {relatedArticle.title}
                        </h3>

                        <div className="flex items-center gap-4 text-sm text-muted-foreground">
                          <div className="flex items-center gap-1.5">
                            <Clock className="h-4 w-4" />
                            <span>{relatedArticle.readTime}</span>
                          </div>
                        </div>

                        <div className="flex items-center text-sm font-medium text-primary group-hover:underline pt-2">
                          {t("landing.blogPost.readMore")}
                          <ArrowRight className="ml-1 h-4 w-4 group-hover:translate-x-1 transition-transform" />
                        </div>
                      </div>
                    </Card>
                  </Link>
                </motion.div>
              ))}
            </div>

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.6, delay: 0.3 }}
              className="text-center mt-12"
            >
              <Link href="/blog">
                <Button
                  size="lg"
                  variant="outline"
                  className="h-12 px-8 text-base group"
                  data-testid="button-view-all-articles"
                >
                  {t("landing.blogPost.viewAllArticles")}
                  <ArrowRight className="ml-2 h-5 w-5 group-hover:translate-x-1 transition-transform duration-200" />
                </Button>
              </Link>
            </motion.div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}

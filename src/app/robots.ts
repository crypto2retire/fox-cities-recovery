import { MetadataRoute } from 'next';
import {siteBrand} from '@/lib/site-brand';

const BASE = siteBrand.origin;

// robots.txt — allow crawling and point at the sitemap.
export default function robots(): MetadataRoute.Robots {
  if(!BASE || siteBrand.developmentLabel)return {rules:[{userAgent:"*",disallow:"/"}]};
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/admin', '/api/'],
      },
    ],
    sitemap: `${BASE}/sitemap.xml`,
  };
}

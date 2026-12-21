import type {ArticleContent,CmsState,PageContent} from './types';

type PublicArticleRecord={id:string;updatedAt:string;demo?:boolean;live:ArticleContent};
type PublicPageRecord={id:string;updatedAt:string;system?:boolean;live:PageContent};
/** Wire format for the public site, never for a backoffice/editor snapshot. */
export type PublicClientState=Omit<CmsState,'articles'|'pages'>&{
 publicContentFormat:'published-content-v1';
 articles:PublicArticleRecord[];
 pages:PublicPageRecord[];
};

/** loadState(true) flattens live into every record. Send that content only once. */
export function publicClientState(state:CmsState):PublicClientState{
 return {
  ...state,publicContentFormat:'published-content-v1',
  articles:state.articles.flatMap(row=>row.live&&!row.deletedAt?[{id:row.id,updatedAt:row.updatedAt,...(row.demo!==undefined?{demo:row.demo}:{}),live:row.live}]:[]),
  pages:state.pages.flatMap(row=>row.live&&!row.deletedAt?[{id:row.id,updatedAt:row.updatedAt,...(row.system!==undefined?{system:row.system}:{}),live:row.live}]:[])
 };
}

/** Preserve existing publication filters, links, SEO and renderers after hydration. */
export function restorePublicClientState(value:CmsState|PublicClientState):CmsState{
 if(!('publicContentFormat' in value))return value;
 const {publicContentFormat,...state}=value;
 return {
  ...state,
  articles:value.articles.map(row=>({...row.live,...row,status:'published',scheduledAt:'',revisions:[]})),
  pages:value.pages.map(row=>({...row.live,...row,status:'published',revisions:[]}))
 };
}

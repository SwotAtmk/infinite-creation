'use client';
// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import dynamic from 'next/dynamic';

// Studio UI 与 Vite 版一致，纯客户端渲染（组件在 effect 里访问 window/location），故关掉 SSR。
const StudioApp = dynamic(() => import('./studio/App.jsx'), { ssr: false });

export default function Page() {
  return <StudioApp />;
}

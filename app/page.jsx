'use client';
// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import DirectorPage from './pages/DirectorPage';
import { ToastProvider } from './studio/components/toast.jsx';

// Studio UI 与 Vite 版一致，纯客户端渲染（组件在 effect 里访问 window/location），故关掉 SSR。
const StudioApp = dynamic(() => import('./studio/App.jsx'), { ssr: false });

// 3D导演台独占全屏：脱离常规页面布局，视口铺满浏览器（URL: /?mode=director）。
// Studio 主体不受影响，仅该 mode 下切换到导演台视图。
function useDirectorMode() {
  const [director, setDirector] = useState(false);
  useEffect(() => {
    const sync = () => setDirector(new URLSearchParams(window.location.search).get('mode') === 'director');
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return director;
}

export default function Page() {
  const director = useDirectorMode();
  if (director) {
    return (
      <ToastProvider>
        <DirectorPage />
      </ToastProvider>
    );
  }
  return <StudioApp />;
}

// SwotAtmk/infinite-creation · 开源地址 https://github.com/SwotAtmk/infinite-creation
import './globals.css';

export const metadata = {
  title: '无限创作 Studio',
  description: '小说 → 视频 · 全自动 Agent',
  icons: {
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23121418'/%3E%3Cpath d='M16 6l2.2 7.8L26 16l-7.8 2.2L16 26l-2.2-7.8L6 16l7.8-2.2z' fill='%23E8B15C'/%3E%3C/svg%3E",
  },
};

// Studio 是纯暗色界面（原 Vite 版 index.html 的 <meta name="color-scheme" content="dark">）
export const viewport = { colorScheme: 'dark' };

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: ["selector", ".dark"],
  theme: {
    extend: {
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        // v7 design tokens used by the ported session reader
        app: "var(--bg-app)",
        sidebar: "var(--bg-sidebar)",
        subtle: "var(--bg-subtle)",
        selected: "var(--bg-selected)",
        surface: "var(--bg-card)",
        "border-strong": "var(--border-strong)",
        fg: {
          1: "var(--text-1)",
          2: "var(--text-2)",
          3: "var(--text-3)",
        },
        action: {
          DEFAULT: "var(--action-bg)",
          fg: "var(--action-fg)",
          hover: "var(--action-hover)",
          text: "var(--action-text)",
          soft: "var(--action-soft)",
        },
        inverse: {
          DEFAULT: "var(--inverse-bg)",
          fg: "var(--inverse-fg)",
          hover: "var(--inverse-hover)",
        },
        overlay: "var(--overlay)",
        "control-off": "var(--control-off)",
        success: {
          DEFAULT: "var(--success)",
          text: "var(--success-text)",
          soft: "var(--success-soft)",
        },
        warning: {
          DEFAULT: "var(--warning)",
          text: "var(--warning-text)",
          soft: "var(--warning-soft)",
        },
        danger: {
          DEFAULT: "var(--danger)",
          text: "var(--danger-text)",
          soft: "var(--danger-soft)",
        },
        agent: {
          claude: "var(--agent-claude)",
          codex: "var(--agent-codex)",
          gemini: "var(--agent-gemini)",
          opencode: "var(--agent-opencode)",
          pi: "var(--agent-pi)",
          generic: "var(--agent-generic)",
        },
        diff: {
          add: "var(--diff-add-bg)",
          del: "var(--diff-del-bg)",
        },
        blue: {
          400: "#409CFF",
          500: "#0A84FF",
          600: "#0060DF",
        },
        gray: {
          50: "#fafafa",
          100: "#f4f4f5",
          200: "#e4e4e7",
          300: "#d4d4d8",
          400: "#a1a1aa",
          500: "#71717a",
          600: "#636366",
          700: "#48484A",
          800: "#3A3A3C",
          900: "#2C2C2E",
          950: "#1C1C1E",
        },
        green: {
          100: "#d1fae5",
          500: "#10b981",
        },
        red: {
          100: "#fee2e2",
          500: "#ef4444",
        },
        amber: {
          100: "#fef3c7",
          500: "#f59e0b",
        },
      },
      // 裸 border-* / divide-* 类（未显式指定颜色）默认取 Tailwind 的浅灰
      // #e4e4e7，深色模式下会变成刺眼的亮线；改为跟随 --border 主题变量，
      // 浅色模式下该值恰为 #e4e4e7，外观不变，深色模式下切换为深灰。
      borderColor: {
        DEFAULT: "hsl(var(--border))",
      },
      boxShadow: {
        sm: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
        md: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
        lg: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
        "v7-sm": "var(--shadow-sm)",
        "v7-md": "var(--shadow-md)",
        "v7-lg": "var(--shadow-lg)",
      },
      borderRadius: {
        sm: "0.375rem",
        md: "0.5rem",
        lg: "0.75rem",
        xl: "0.875rem",
        control: "6px",
        panel: "10px",
        dialog: "14px",
      },
      fontSize: {
        badge: ["var(--fs-badge)", { lineHeight: "var(--lh-badge)", fontWeight: "500" }],
        caption: ["var(--fs-caption)", { lineHeight: "var(--lh-caption)" }],
        body: ["var(--fs-body)", { lineHeight: "var(--lh-body)" }],
        strong: ["var(--fs-strong)", { lineHeight: "var(--lh-strong)", fontWeight: "500" }],
        section: ["var(--fs-section)", { lineHeight: "var(--lh-section)", fontWeight: "600" }],
        title: ["var(--fs-title)", { lineHeight: "var(--lh-title)", fontWeight: "600" }],
        page: ["var(--fs-page)", { lineHeight: "var(--lh-page)", fontWeight: "600" }],
      },
      spacing: {
        control: "var(--h-control)",
        "control-sm": "var(--h-control-sm)",
      },
      fontFamily: {
        // 使用与之前版本保持一致的系统字体栈
        sans: [
          "-apple-system",
          "BlinkMacSystemFont",
          '"Segoe UI"',
          "Roboto",
          '"Helvetica Neue"',
          "Arial",
          "sans-serif",
        ],
        mono: [
          "ui-monospace",
          "SFMono-Regular",
          '"SF Mono"',
          "Consolas",
          '"Liberation Mono"',
          "Menlo",
          // Consolas 等常见等宽字体不含中文字形。显式回退到无衬线 CJK
          // 字体，避免 Windows 在通用 monospace 下将汉字渲染成宋体。
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Noto Sans CJK SC"',
          "monospace",
        ],
      },
      animation: {
        "fade-in": "fadeIn 0.5s ease-out",
        "slide-up": "slideUp 0.5s ease-out",
        "slide-down": "slideDown 0.3s ease-out",
        "slide-in-right": "slideInRight 0.3s ease-out",
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
      keyframes: {
        fadeIn: {
          "0%": {
            opacity: "0",
          },
          "100%": {
            opacity: "1",
          },
        },
        slideUp: {
          "0%": {
            transform: "translateY(20px)",
            opacity: "0",
          },
          "100%": {
            transform: "translateY(0)",
            opacity: "1",
          },
        },
        slideDown: {
          "0%": {
            transform: "translateY(-100%)",
            opacity: "0",
          },
          "100%": {
            transform: "translateY(0)",
            opacity: "1",
          },
        },
        slideInRight: {
          "0%": {
            transform: "translateX(100%)",
            opacity: "0",
          },
          "100%": {
            transform: "translateX(0)",
            opacity: "1",
          },
        },
        "accordion-down": {
          from: {
            height: "0",
          },
          to: {
            height: "var(--radix-accordion-content-height)",
          },
        },
        "accordion-up": {
          from: {
            height: "var(--radix-accordion-content-height)",
          },
          to: {
            height: "0",
          },
        },
      },
    },
  },
  plugins: [],
};


// 由 maccms-source-checker 自动生成于 2026-12-31T05:19:53.028Z
// 检测通过 25/59 个接口。仅用于个人学习研究。
const CUSTOMER_SITES = {
    juliang: {
        api: 'https://api.juliang.live/api/provide/vod',
        name: '巨量资源',
    },
    guangsuapi: {
        api: 'https://api.guangsuapi.com/api.php/provide/vod',
        name: '光速资源',
    },
    jyzyapi: {
        api: 'http://jyzyapi.com/api.php/provide/vod',
        name: '金鹰资源',
    },
    hongniuzy2: {
        api: 'https://www.hongniuzy2.com/api.php/provide/vod',
        name: '红牛资源',
    },
    hhzyapi: {
        api: 'https://hhzyapi.com/api.php/provide/vod',
        name: '豪华资源',
    },
    huyaapi: {
        api: 'https://www.huyaapi.com/api.php/provide/vod',
        name: '虎牙资源',
    },
    moduapi: {
        api: 'https://caiji.moduapi.cc/api.php/provide/vod',
        name: '魔都资源',
    },
    s360zy: {
        api: 'https://360zy.com/api.php/provide/vod',
        name: '360采集',
    },
    guangsuapi2: {
        api: 'https://api.guangsuapi.com/api.php/provide/vod',
        name: '光速采集',
    },
    apibdzy: {
        api: 'https://api.apibdzy.com/api.php/provide/vod',
        name: '百度采集',
    },
    ckzy: {
        api: 'https://ckzy.me/api.php/provide/vod',
        name: 'ckzy采集',
    },
    qijiyun: {
        api: 'http://cmsyun2.qijiyun.vip/api.php/provide/vod',
        name: '新4K采集',
    },
    ffzy: {
        api: 'http://ffzy.tv/api.php/provide/vod',
        name: '影视 | 非凡[直连]',
    },
    subocj: {
        api: 'https://subocj.com/api.php/provide/vod',
        name: '速播┃资源',
    },
    yyzytv: {
        api: 'https://api.yyzy-tv.vip/inc/apijson.php',
        name: '优质┃采集',
    },
    huyazy: {
        api: 'https://huyazy.net/api.php/provide/vod',
        name: '虎牙┃资源',
    },
    ukuapi88: {
        api: 'https://api.ukuapi88.com/api.php/provide/vod',
        name: 'U酷┃资源',
    },
    lzizy8: {
        api: 'https://lzizy8.com/api.php/provide/vod',
        name: '量子┃二号',
    },
    jjzyapi: {
        api: 'http://caiji.jjzyapi.com/api.php/provide/vod',
        name: '巨量┃资源',
    },
    jisuziyuan: {
        api: 'http://www.jisuziyuan.com/api.php/provide/vod',
        name: '极速┃二号',
    },
    dyttzy5: {
        api: 'http://dyttzy5.tv/api.php/provide/vod',
        name: '天堂┃弹幕',
    },
    zitv: {
        api: 'http://www.zitv.cc/api.php/provide/vod',
        name: '天天┃影视',
    },
    mdzyapi: {
        api: 'https://www.mdzyapi.com/api.php/provide/vod',
        name: '🥬魔都资源',
    },
    zuidapi: {
        api: 'https://api.zuidapi.com/api.php/provide/vod',
        name: '🥬最大资源',
    },
    dyttcj: {
        api: 'https://api.dyttcj.com/api.php/provide/vod',
        name: '🍀┃天堂┃资源',
    }
};

// 调用全局方法合并
if (window.extendAPISites) {
    window.extendAPISites(CUSTOMER_SITES);
} else {
    console.error("错误：请先加载 config.js！");
}

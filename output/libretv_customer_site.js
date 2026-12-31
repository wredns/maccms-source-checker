// 由 maccms-source-checker 自动生成于 2026-12-31T15:14:39.404Z
// 检测通过 20/54 个接口。仅用于个人学习研究。
const CUSTOMER_SITES = {
    ckzy_d24e70: {
        api: 'https://ckzy.me/api.php/provide/vod',
        name: 'ckzy采集',
    },
    moduapi_db51e1: {
        api: 'https://caiji.moduapi.cc/api.php/provide/vod',
        name: '魔都资源',
    },
    hongniuzy2_5d4eb4: {
        api: 'https://www.hongniuzy2.com/api.php/provide/vod',
        name: '红牛资源',
    },
    s360zy_06ac92: {
        api: 'https://360zy.com/api.php/provide/vod',
        name: '360采集',
    },
    rycjapi_a6452a: {
        api: 'https://cj.rycjapi.com/api.php/provide/vod',
        name: '如意资源',
    },
    changzhang_c8b249: {
        api: 'https://api.changzhang.tv/api.php/provide/vod',
        name: '厂长┃二号',
    },
    cmsyun2_75abc9: {
        api: 'http://cmsyun2.qijiyun.vip/api.php/provide/vod',
        name: '新4K采集',
    },
    jyzyapi_e88f2e: {
        api: 'https://jyzyapi.com/api.php/provide/vod',
        name: '金鹰资源',
    },
    dyttzyapi_318252: {
        api: 'https://caiji.dyttzyapi.com/api.php/provide/vod',
        name: '电影天堂资源',
    },
    yyzytv_a398d9: {
        api: 'https://api.yyzy-tv.vip/inc/apijson.php',
        name: '优质┃采集',
    },
    ukuapi88_11d51c: {
        api: 'https://api.ukuapi88.com/api.php/provide/vod',
        name: 'U酷┃资源',
    },
    ffzyapi_0c379e: {
        api: 'https://cj.ffzyapi.com/api.php/provide/vod',
        name: '非凡资源',
    },
    guangsuapi_138f25: {
        api: 'https://api.guangsuapi.com/api.php/provide/vod',
        name: '光速资源',
    },
    jszyapi_34b632: {
        api: 'https://jszyapi.com/api.php/provide/vod',
        name: '极速资源',
    },
    wujinapi_9360ba: {
        api: 'https://api.wujinapi.me/api.php/provide/vod',
        name: '无尽采集2',
    },
    zuidapi_115c69: {
        api: 'https://api.zuidapi.com/api.php/provide/vod',
        name: '最大资源',
    },
    subocaiji_8db22a: {
        api: 'https://subocaiji.com/api.php/provide/vod',
        name: '素博资源',
    },
    hhzyapi_bca68c: {
        api: 'https://hhzyapi.com/api.php/provide/vod',
        name: '豪华资源',
    },
    juliang_b571bb: {
        api: 'https://api.juliang.live/api/provide/vod',
        name: '巨量资源',
    },
    jjzyapi_c45be6: {
        api: 'http://caiji.jjzyapi.com/api.php/provide/vod',
        name: '巨量┃资源',
    }
};

// 调用全局方法合并
if (window.extendAPISites) {
    window.extendAPISites(CUSTOMER_SITES);
} else {
    console.error("错误：请先加载 config.js！");
}

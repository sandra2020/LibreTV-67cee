// 全局常量配置
const PROXY_URL = '/proxy/';    // 适用于 Cloudflare, Netlify (带重写), Vercel (带重写)
// const HOPLAYER_URL = 'https://hoplayer.com/index.html';
const SEARCH_HISTORY_KEY = 'videoSearchHistory';
const MAX_HISTORY_ITEMS = 5;

// 密码保护配置
// 注意：PASSWORD 环境变量是必需的，所有部署都必须设置密码以确保安全
const PASSWORD_CONFIG = {
    localStorageKey: 'passwordVerified',  // 存储验证状态的键名
    verificationTTL: 90 * 24 * 60 * 60 * 1000  // 验证有效期（90天，约3个月）
};

// 网站信息配置
const SITE_CONFIG = {
    name: 'LibreTV',
    url: 'https://libretv.is-an.org',
    description: '免费在线视频搜索与观看平台',
    logo: 'image/logo.png',
    version: '1.0.3'
};
// API站点配置
const API_SITES = {
	dyttzy: {
        api: 'http://caiji.dyttzyapi.com/api.php/provide/vod',
        name: '电影天堂资源',
        detail: 'http://caiji.dyttzyapi.com', 
    },
    ruyi: {
        api: 'https://cj.rycjapi.com/api.php/provide/vod',
        name: '如意资源',
    },
    bfzy: {
        api: 'https://bfzyapi.com/api.php/provide/vod',
        name: '暴风资源',
    },
    tyyszy: {
        api: 'https://tyyszy.com/api.php/provide/vod',
        name: '天涯资源',
    },
    xiaomaomi: {
        api: 'https://zy.xmm.hk/api.php/provide/vod',
        name: '小猫咪资源',
    },
    ffzy: {
        api: 'http://ffzy5.tv/api.php/provide/vod',
        name: '非凡影视',
        detail: 'http://ffzy5.tv', 
    },
    heimuer: {
        api: 'https://json.heimuer.xyz/api.php/provide/vod',
        name: '黑木耳',
        detail: 'https://heimuer.tv', 
    },
    zy360: {
        api: 'https://360zy.com/api.php/provide/vod',
        name: '360资源',
    },
    iqiyi: {
        api: 'https://www.iqiyizyapi.com/api.php/provide/vod',
        name: 'iqiyi资源',
    },
    wolong: {
        api: 'https://wolongzyw.com/api.php/provide/vod',
        name: '卧龙资源',
    }, 
    hwba: {
        api: 'https://cjhwba.com/api.php/provide/vod',
        name: '华为吧资源',
    },
    jisu: {
        api: 'https://jszyapi.com/api.php/provide/vod',
        name: '极速资源',
        detail: 'https://jszyapi.com', 
    },
    dbzy: {
        api: 'https://dbzy.tv/api.php/provide/vod',
        name: '豆瓣资源',
    },
    mozhua: {
        api: 'https://mozhuazy.com/api.php/provide/vod',
        name: '魔爪资源',
    },
    mdzy: {
        api: 'https://www.mdzyapi.com/api.php/provide/vod',
        name: '魔都资源',
    },
    zuid: {
        api: 'https://api.zuidapi.com/api.php/provide/vod',
        name: '最大资源'
    },
    yinghua: {
        api: 'https://m3u8.apiyhzy.com/api.php/provide/vod',
        name: '樱花资源'
    },
    baidu: {
        api: 'https://api.apibdzy.com/api.php/provide/vod',
        name: '百度云资源'
    },
    wujin: {
        api: 'https://api.wujinapi.me/api.php/provide/vod',
        name: '无尽资源'
    },
    wwzy: {
        api: 'https://wwzy.tv/api.php/provide/vod',
        name: '旺旺短剧'
    },
    ikun: {
        api: 'https://ikunzyapi.com/api.php/provide/vod',
        name: 'iKun资源'
    },
    lzi: {
        api: 'https://cj.lziapi.com/api.php/provide/vod/',
        name: '量子资源站'
    },
    '最大资源':{
			name:  '🟡最大┃三级',
            api: 'http://zuidazy.me/api.php/provide/vod/'
           
           
        },
        'U酷资源1':{
			name: '🟡U酷┃电影',
          
            api: 'https://api.ukuapi.com/api.php/provide/vod/'},

        
          '*AIvin':{
         name: '🔞AIvin',
       
         api: 'http://lbapiby.com/api.php/provide/vod/at/xml'
         },

         'KpgxdyE':{
          name: '🔞黄AV┃<=这或主页换接口', 
         
          api: 'https://www.pgxdy.com/api/xml.php'
         
          },

        '*富二代资源':{
			name:  '🔞富二代┃<=这或主页换接口',
          
            api: 'http://f2dcj6.com/sapi/?ac=videolist'
        },

        '*番号资源':{
			name:  '🔞番号┃<=这或主页换接口',
          
            api: 'http://fhapi9.com/api.php/provide/vod/'
        },

        '*老鸭资源':{
			name:  '🔞老鸭┃<=这或主页换接口',
          
            api: 'https://api.apilyzy.com/api.php/provide/vod/'},

        '*美少女资源':{
			name:  '🔞美少女┃<=这或主页换接口',
          
            api: 'https://www.msnii.com/api/xml.php'},

        '*淫水机资源':{
			name:  '🔞淫水机┃<=这或主页换接口',
          
            api: 'https://www.xrbsp.com/api/xml.php'},

        '*香奶儿资源':{
			name:  '🔞香奶儿┃<=这或主页换接口',
          
            api: 'https://www.gdlsp.com/api/xml.php'},

        '*白嫖资源':{
			name:  '🔞白嫖┃<=这或主页换接口',
          
            api: 'https://www.kxgav.com/api/xml.php'
            
        },


    
        '奶香m':{
			name:  '(vpn)奶香香',
          
            api: 'https://Naixxzy.com/api.php/provide/vod/?ac=list'},

    'dadiapi.com':{name: '(vpn)大地采集',
    
      api: 'http://dadiapi.com/api.php'
      
    },

    '155':{
      name: '(vpn)155采集┃<=这或主页换接口',
      api: 'https://155api.com/api.php/provide/vod/at/xml'
      
      
    },
        '155专场':{
			name:  '(vpn)155采集2┃<=这或主页换接口',
          
            api: 'https://155api.com/api.php/provide/vod/'
           
        },
        '奥斯卡':{
			name:  '(vpn)奥斯卡┃<=这或主页换接口',
          
            api: 'https://aosikazy.com/api.php/provide/vod/?ac=list'},
        '探探':{
			name:  '(vpn)探探采集',
          
            api: 'https://apittzy.com/api.php/provide/vod/at/xml/'
            
           
        },
        '辣椒专场':{
			name:  '(vpn)辣椒采集',
          
            api: 'https://apilj.com/api.php/provide/vod/'
           
        },
        '葡萄':{
			name:  '(vpn)采集.葡萄资源',
          
            api: 'https://caiji.putaozyw.net/inc/apijson_vod.php'},
        '森林':{
			name:  '(vpn)森林资源',
          
            api: 'https://beiyong.slapibf.com/api.php/provide/vod/?ac=list'},
    '森林专场':{name: '(vpn)森林采集',
    
      api: 'https://slapibf.com/api.php/provide/vod/'
     
    },
    '*皇冠资源':{name: '(vpn)皇冠采集',
    

      api: 'https://hghhh.com/api.php/provide/vod/'
      
      
    },

    'timizy':{name: '(vpn)甜蜜资源 ',
    
      api: 'https://timizy10.cc/api.php/provide/vod/?ac=list'
    
     
      
    },
    '玉兔专场':{name: '(vpn)玉兔采集',
    
      api: 'https://apiyutu.com/api.php/provide/vod/'
     
    },

    'chengren':{name: '(vpn)伙伴天空',
    
      api: 'https://www.partnersky-horoskop.com/api.php/provide/vod/',
      
      
    },


    
       '性南国':{
		   name: '(vpn)性南国',
    
      		api: 'https://api.sexnguon.com/api.php/provide/vod/',
      
     
      
    },


'*91麻豆':{name:'(vpn)91麻豆',api:'https://91md.me/api.php/provide/vod/'},
        'pwd_91md':{
			name:  '(vpn)91麻豆1',
          
            api: 'https://91md.me/api.php/provide/vod/from/mdm3u8/'
            },
'*色猫资源':{name:'(vpn)色猫资源',api:'https://api.maozyapi.com/inc/apijson_vod.php'},
'*环亚资源':{name:'(vpn)环亚资源',api:'http://wmcj8.com/inc/sapi.php'},
'*鲨鱼资源':{name:'(vpn)鲨鱼资源',api:'https://shayuapi.com/api.php/provide/vod/'},
'afasu':{name: '(vpn)小湿妹资源',  api: 'https://www.afasu.com/api/xml.php'  },

'*博天堂':{name:'(vpn)博天堂三级片',api:'http://bttcj.com/inc/sapi.php'},

    '易看资源-伦理':{name: '(vpn)易看三级片',
    
      api: 'https://api.yikanapi.com/api.php/provide/vod/',
      
      
    },
    'kkzy.me':{name: '(vpn)可可三级片',
    
      api: 'https://kkzy.me/api.php/provide/vod/'
      
    },

    '处女控':{name: '(vpn)CK三级片',
    
      api: 'https://ckzy.me/api.php/provide/vod/',
      
     
      
    },




        '*乐播':{
			name:  '(vpn)乐播',
          
            api: 'https://lbapi9.com/api.php/provide/vod/at/xml'
        },
        '*探探资源':{
			name:  '(vpn)探探资源',
          
            api: 'https://apittzy.com/api.php/provide/vod/at/xml'       },
        '*大地资源':{
			name:  '(vpn)大地资源',
          
            api: 'https://dadiapi.com/api.php'},
        '*辣椒资源':{
			name:  '(vpn)辣椒资源',
          
            api: 'https://apilj.com/api.php/provide/vod/at/json/'},
        '*鲨鱼资源':{
			name:  '(vpn)鲨鱼资源',
          
            api: 'https://shayuapi.com/api.php/provide/vod/'},
        '暴风':{
			name:  '暴风┃三级(vpn)',
          
            api: 'https://bfzyapi.com/api.php/provide/vod/?ac=list'
        },

        'csp_xml_ikun':{
			name:  '爱坤┃三级(vpn)',
          
            api: 'https://ikunzyapi.com/api.php/provide/vod/from/ikm3u8/at/json'
                },
       '*老鸭资源':{          
			name: '*老鸭资源',
            api: 'https://api.apilyzy.com/api.php/provide/vod/',
            
        },
       '*狼少年':{          
			name: '*狼少年',
            api: 'http://cjmygzy.com/inc/sapi.php?ac=videolist'
        },
       '*酷伦理':{          
			name: '全是三级片',
            api: 'https://api.kudian70.com/api.php/provide/vod/',
            
        },
       '*影库资源':{          
			name: '*影库资源',
            api: 'https://api.ykapi.net/api.php/provide/vod/',
            
        },
       '*奶茶资源':{          
			name: '*奶茶资源',
            api: 'https://caiji.naichaapi.com/inc/apijson_vod.php',
            
        },
       '*爱播资源':{          
			name: '*爱播资源',
            api: 'https://cj.apiabzy.com/api.php/provide/vod/',
            
        },
       '*美少女资源':{          
			name: '*美少女资源',
            api: 'https://www.msnii.com/api/xml.php',
            
        },
       '*淫水机资源':{          
			name: '*淫水机资源',
            api: 'https://www.xrbsp.com/api/xml.php',
            
        },
       '*香奶儿资源':{          
			name: '*香奶儿资源',
            api: 'https://www.gdlsp.com/api/xml.php',
            
        },
       '*白嫖资源':{          
			name: '*白嫖资源',
            api: 'https://www.kxgav.com/api/xml.php',
            
        },
       '*小湿妹资源':{          
			name: '*小湿妹资源',
            api: 'https://www.afasu.com/api/xml.php',
            
        },
       '*AVZY6888资源':{          
			name: '*AVZY6888资源',
            api: 'http://m.7777688.com/inc/apijson.php',
            
        },
       '*探探资源':{          
			name: '*探探资源',
            api: 'https://apittzy.com/api.php/provide/vod/at/xml',
           
        },
       '*秀色资源':{          
			name: '*秀色资源',
            api: 'https://api.xiuseapi.com/api.php/provide/vod/at/xml',
            
        },
       '*色色资源':{          
			name: '*色色资源',
            api: 'http://m.7777688.com/inc/api.php/'
        },
       '*色色资源':{          
			name: '*色色资源',
            api: 'http://secj8.com/inc/sapi.php?ac=videolist',
            
        },
       '*利来资源':{          
			name: '*利来资源',
            api: 'http://llzxcj.com/inc/sck.php?ac=videolist'
        },
       '*佳丽资源':{          
			name: '*佳丽资源',
            api: 'http://www.jializyzapi.com/api.php/provide/vod/',
            
        },
       '*速度资源':{          
			name: '*速度资源',
            api: 'http://www.ggmmzy.com:9999/inc/xml'
        },
       '哥哥妹妹':{          
			name: '哥哥妹妹',
            api: 'http://www.ggmmzy.com:9999/inc/xml',
          
        },
       '*速播资源':{          
			name: '*速播资源',
            api: 'https://api.suboapi.com/api.php/provide/vod/',
            
        },
       '*酷豆2':{          
			name: '*酷豆2有图',
            api: 'https://api.kdapi.info/api.php/provide/vod/',
            
        },
       '*色屌丝资源':{          
			name: '*色屌丝资源3',
            api: 'http://sdszyapi.com/home/cjapi/asbb/mc10/vod/xml',
            
        },
       '*小姐姐资源':{          
			name: '*小姐姐资源3',
            api: 'https://xjjzyapi.com/home/cjapi/askl/mc10/vod/xml',
            
        },
       '*爱看资源':{          
			name: '*爱看资源',
            api: 'http://www.aikanzyz9.com/inc/apijson_vod.php',
            
        },
       '*一本道资源':{          
			name: '*一本道资源',
            api: 'https://www.caiji03.com/home/cjapi/cfg8/mc10/vod/xml',
            
        },
       '*S':{          
			name: '*S',
            api: 'http://secj8.com/inc/sapi.php?ac=videolist'
        },
       '*A':{          
			name: '*A',
            api: 'http://m.7777688.com/inc/api.php'
        },
       '*J':{          
			name: '*J',
            api: 'http://mygzycj.com/api.php?ac=list'
        },
       '*来':{          
			name: '*来',
            api: 'http://llzxcj.com/inc/sck.php?ac=videolist'
        },
       '*草榴视频':{          
			name: '*草榴视频',
            api: 'https://www.caiji02.com/home/cjapi/cfas/mc10/vod/xml',
            
        },
       '*JAV名优':{          
			name: '*JAV名优',
            api: 'http://mygzycj.com/api.php?ac=list'
        },
       '环':{          
			name: '环',
            api: 'http://wmcj8.com/inc/sapi.php',
            
        },
       '*富二代资源':{          
			name: '*富二代资源',
            api: 'http://f2dcj6.com/sapi/?ac=videolist'
        },
       '*番号资源':{          
			name: '*番号资源',
            api: 'http://fhapi9.com/api.php/provide/vod/'
        },
       '*麻豆视频':{          
			name: '*麻豆视频',
            api: 'https://www.caiji04.com/home/cjapi/cfc7/mc10/vod/xml',
            
        },
       '*字幕在线':{          
			name: '*字幕在线',
            api: 'http://zmcj88.com/sapi?ac=videolist'
        },
       '*玖玖资源':{          
			name: '*玖玖资源',
            api: 'http://99zywcj.com/inc/sapi.php?ac=videolist'
        },
       '*天堂福利':{          
			name: '*天堂福利',
            api: 'https://bttcj.com/inc/sapi.php'
        },
       '*环亚资源':{          
			name: '*环亚资源',
            api: 'http://wmcj8.com/inc/sapi.php?ac=videolist'
        },
       '*字幕网':{          
			name: '*字幕网',
            api: 'http://zmcj88.com/sapi?ac=videolist'
        },
       '*乐播':{          
			name: '*乐播',
            api: 'https://lbapi9.com/api.php/provide/vod/at/xml'
        },
       '*99资源':{          
			name: '*99资源',
            api: 'http://99zy.pw/api.php/provide/vod/'
        },
       '*523资源':{          
			name: '*523资源',
            api: 'https://caiji.523zyw.com/inc/apijson_vod.php',
            
        },
       '*丝袜资源':{          
			name: '*丝袜资源',
            api: 'https://siwazyw.cc/api.php/provide/vod/',
            
        },
       '*乐鱼资源':{          
			name: '*乐鱼资源',
            api: 'https://www.leyuzyapi.com/inc/apijson_vod.php',
            
        },
       '*草莓资源':{          
			name: '*草莓资源',
            api: 'https://caiji.caomeiapi.com/inc/apijson_vod.php',
            
        },
       '*色窝资源':{          
			name: '*色窝资源',
            api: 'https://sewozyapi.com/api.php/provide/vod/',
            
        },
       '*淫窝资源':{          
			name: '*淫窝资源',
            api: 'https://api.yinwoapi.com/api.php/provide/vod/',
            
        },
       '*52AVAV':{          
			name: '*52AVAV',
            api: 'https://52zyapi.com/home/cjapi/asda/mc10/vod/xml',
            
        },
       '*我要啪啪':{          
			name: '*我要啪啪',
            api: 'http://www.caiji21.com/home/cjapi/klkl/mc10/vod/xml',
            
        },
       '*AV集中淫':{          
			name: '*AV集中淫',
            api: 'https://www.caiji22.com/home/cjapi/klp0/mc10/vod/xml',
            
        },
       '*夜夜撸资源':{          
			name: '*夜夜撸资源',
            api: 'https://www.caiji23.com/home/cjapi/kls6/mc10/vod/xml',
            
        },
       '*大屌丝资源':{          
			name: '*大屌丝资源',
            api: 'http://www.caiji24.com/home/cjapi/p0d2/mc10/vod/xml',
            
        },
       '*咪咪资源':{          
			name: '*咪咪资源',
            api: 'http://www.caiji25.com/home/cjapi/p0as/mc10/vod/xml',
            
        },
       '*鲍鱼AV':{          
			name: '*鲍鱼AV',
            api: 'http://caiji26.com/home/cjapi/p0g8/mc10/vod/xml',
            
        },
       '*精工厂资源':{          
			name: '*精工厂资源',
            api: 'https://jgczyapi.com/home/cjapi/kld2/mc10/vod/xml',
            
        },
       '*点点娱乐':{          
			name: '*点点娱乐',
            api: 'https://xx55zyapi.com/home/cjapi/ascf/mc10/vod/xml',
            
        },
       '*大MM资源':{          
			name: '*大MM资源',
            api: 'https://www.dmmapi.com/home/cjapi/asd2c7/mc10/vod/xml',
            
        },
       '*黄瓜TV资源':{          
			name: '*黄瓜TV资源',
            api: 'https://www.caiji10.com/home/cjapi/cfs6/mc10/vod/xml',
            
        },
       '*快播盒子资源':{          
			name: '*快播盒子资源',
            api: 'https://www.caiji09.com/home/cjapi/cfp0/mc10/vod/xml',
            
        },
       '*大香蕉资源':{          
			name: '*大香蕉资源',
            api: 'https://www.caiji08.com/home/cjapi/cfkl/mc10/vod/xml',
            
        },
       '*日本AV在线':{          
			name: '*日本AV在线',
            api: 'https://www.caiji07.com/home/cjapi/cfcf/mc10/vod/xml',
            
        },
       '*久久热在线':{          
			name: '*久久热在线',
            api: 'https://www.caiji06.com/home/cjapi/cfbb/mc10/vod/xml',
            
        },
       '*青青草视频':{          
			name: '*青青草视频',
            api: 'https://www.caiji05.com/home/cjapi/cfda/mc10/vod/xml',
            
        },
       '*亚洲成人在线':{          
			name: '*亚洲成人在线',
            api: 'https://www.caiji01.com/home/cjapi/cfd2/mc10/vod/xml',
            
        },
       '*大地资源':{          
			name: '*大地资源',
            api: 'https://dadiapi.com/api.php',
            
        },
       '*辣椒资源':{          
			name: '*辣椒资源',
            api: 'https://apilj.com/api.php/provide/vod/at/json/',
            
        },
       '*博天堂':{          
			name: '*博天堂',
            api: 'http://bttcj.com/inc/sapi.php',
            
        },
       '*久草资源':{          
			name: '*久草资源',
            api: 'http://jcspcj8.com/api?ac=videolist',
            
        },
       '*鲨鱼资源':{          
			name: '*鲨鱼资源',
            api: 'https://shayuapi.com/api.php/provide/vod/',
            
        },
'葡萄资源': {
      name: '葡萄资源',
      
      api: 'https://caiji.putaozy.net/inc/api.php',
      
    },
    '探探资源': {
      name: '探探资源',
      
      api: 'https://apittzy.com/api.php/provide/vod/at/xml',
      
    },
    'KK资源网': {
      name: 'KK资源网',
      
      api: 'https://kkzy.me/api.php/provide/vod/at/xmlsea',
      
    },
    '色猫资源': {
      name: '色猫资源',
      
      api: 'https://api.maozyapi.com/inc/api.php',
      
    },
    '乐播': {
      name: '乐播',
      
      api: 'https://lbapi9.com/api.php/provide/vod/at/xml',
      
    },
    '哥哥妹妹': {
      name: '哥哥妹妹',
      
      api: 'http://www.ggmmzy.com:9999/inc/xml',
      
    },
    'shayu': {
      name: 'shayu',
      
      api: 'https://shayuapi.com/api.php/Seacms/vod/',
      
    },
    '色屌丝': {
      name: '色屌丝',
      
      api: 'http://sdszyapi.com/home/cjapi/asbb/mc10/vod/xml',
      
    },
    '番号资源': {
      name: '番号资源',
      
      api: 'http://fhapi9.com/api.php/provide/vod/at/xml',
      
    },
    '点点娱乐': {
      name: '点点娱乐',
      
      api: 'https://xx55zyapi.com/home/cjapi/ascf/mc10/vod/xml',
      
    },
    '52AVAV': {
      name: '52AVAV',
      
      api: 'https://52zyapi.com/home/cjapi/asda/mc10/vod/xml',
      
    },
    '小姐姐资源': {
      name: '小姐姐资源',
      
      api: 'https://xjjzyapi.com/home/cjapi/askl/mc10/vod/xml',
      
    },
    '色窝资源': {
      name: '色窝资源',
      
      api: 'https://sewozyapi.com/api.php/provide/vod/at/xml',
      
    },
    '大地': {
      name: '大地',
      
      api: 'https://dadiapi.com/api.php',
      
    },
    '老鸭': {
      name: '老鸭',
      
      api: 'https://api.apilyzy.com/api.php/provide/vod/at/xml',
      
    },
    '花魁': {
      name: '花魁',
      
      api: 'https://caiji.huakuiapi.com/inc/apijson_vod.php',
      
    },
    '大MM资源': {
      name: '大MM资源',
      
      api: 'https://www.dmmapi.com/home/cjapi/asd2c7/mc10/vod/xml',
      
    },
    '精工厂资源': {
      name: '精工厂资源',
      
      api: 'https://jgczyapi.com/home/cjapi/kld2/mc10/vod/xml',
      
    },
    '656b916e-94fe-5b57-b300-80ccc1be1cea': {
      name: '辣椒',
      
      api: 'https://apilj.com/api.php/provide/vod/at/json/',
      
    },
    'cee0fca9-1808-5017-9a69-0d9013f95b47': {
      name: '芒果',
      
      api: 'https://mgzyz1.com/api.php/provide/vod/?ac=list',
      
    },
    'b0684274-ce9e-5d4f-bf54-f61afbdaf49d': {
      name: '玉兔',
      
      api: 'https://apiyutu.com/api.php/provide/vod/?ac=list',
      
    },
    '70f4c18c-3276-50f1-adaa-85614f5441eb': {
      name: '森林',
      
      api: 'https://slapibf.com/api.php/provide/vod/?ac=list',
      
    },
    '9d8974ba-ddfc-5e53-b008-29f37e5fc88b': {
      name: '155',
      
      api: 'https://155api.com/api.php/provide/vod/?ac=list',
      
    },
    'a93050f8-e282-521d-9c92-cdbbf5add205': {
      name: '色猫',
      
      api: 'https://caiji.semaozy.net/inc/apijson_vod.php',
      
    },
    '447fa6df-7552-5830-ab64-d45afbf39b42': {
      name: '草榴',
      
      api: 'https://www.caoliuzy.com/api.php/provide/vod/at/json/',
      
    },
    '8a885bf6-666b-5bbf-8669-4c7f1ffb7a71': {
      name: '开云',
      
      api: 'https://kaiyunzy5.com/inc/apijson_vod.php',
      
    },
    'a4d8e39c-5981-5c07-84f8-19ab9839e160': {
      name: '黄瓜',
      
      api: 'https://www.avre00.com/api.php/Prodao/vod/?ac=list',
      
    },
    'ffc08730-71ad-56b8-a153-e2e563e6d64c': {
      name: '奶香',
      
      api: 'https://Naixxzy.com/api.php/provide/vod/?ac=list',
      
    },
    'f81ab05d-3269-5fb9-97bb-1597b00e0e02': {
      name: '伊人',
      
      api: 'https://api.yrzyapi.com/api.php/provide/vod/?ac=list',
      
    },
    'b8b48f6e-9e96-5619-96ba-d884ef9cb442': {
      name: '奥斯卡',
      
      api: 'https://aosikazy.com/api.php/provide/vod/?ac=list',
      
    },
    'f951be46-17fa-5f4f-9f41-ff25d21e8d74': {
      name: '美少女',
      
      api: 'https://www.msnii.com/api/xml.php',
      
    },
    '54658e47-58bb-5221-bec2-82b8a3be2ec4': {
      name: '淫水机',
      
      api: 'https://www.xrbsp.com/api/xml.php',
      
    },
    'f951be46-17fa-5f4f-9f41-ff25d21e8d74': {
      name: '花椒',
      
      api: 'https://apihjzy.com/api.php/provide/vod/at/xml/',
      
    },
    'cfa8e308-0120-5e43-a937-eebb76f99626': {
      name: '丝袜',
      
      api: 'https://www.siwazyw.cc/api.php/provide/vod/at/xml/',
      
    },
    '34cd623c-0b62-5426-a653-9c1db4a850e8': {
      name: '黄AV',
      
      api: 'https://www.pgxdy.com/api/xml.php',
      
    },
    'Osu3dV': {
      name: '香奶儿',
      
      api: 'https://www.gdlsp.com/api/xml.php',
      
    },
    '0e3d48dd-9a80-57d5-800d-148b13983386': {
      name: '菜云',
      
      api: 'https://www.caiyunjidi.com/api/vod.php',
      
    },
    '37f548f0-4a9d-5da4-b3de-87552f2eb8d0': {
      name: '壹壹资源',
      
      api: 'https://www.221zyz.vip/inc/api.php',
      
    },
    '07b96ce7-0791-5f19-9321-ba6085145eef': {
      name: '91麻豆',
      
      api: 'https://91md.me/api.php/provide/vod/at/xml/',
    
    },
    '4eef8bc4-71f8-54fa-bffd-d1d3d9e77dce': {
      name: '白嫖',
      
      api: 'https://www.kxgav.com/api/xml.php',
    
    },
    'f881d19e-9433-56d4-9c06-4a842b280877': {
      name: '爱播',
      
      api: 'https://cj.apiabzy.com/api.php/provide/vod/at/xml/',
    
    },
    '54658e47-58bb-5221-bec2-82b8a3be2ec4': {
      name: '草莓',
      
      api: 'https://caiji.caomeiapi.com/inc/api.php',
    
    },
    'b6b384a4-43d1-5937-babe-c7af2ea5e21b': {
      name: '小湿妹',
      
      api: 'https://www.afasu.com/api/xml.php',
    
    },
    '20a58291-0246-5461-97b6-b080245200dd': {
      name: '久久',
      
      api: 'http://99zy.pw/api.php/provide/vod/at/xml/',
    
    },
    '34cd623c-0b62-5426-a653-9c1db4a850e8': {
      name: '秀色',
      
      api: 'https://api.xiuseapi.com/api.php/provide/vod/at/xml',
    
    },
    'cee0fca9-1808-5017-9a69-0d9013f95b47': {
      name: '芒果',
      
      api: 'https://www.mgav1.cc/api.php/provide/vod/at/xml/',
    
    },
    'f951be46-17fa-5f4f-9f41-ff25d21e8d74': {
      name: '花椒',
      
      api: 'https://cj.apihjzy.com/inc/api.php',
    
    },
    '2286c2fd-8e65-52d2-9a7a-f21ec0cae006': {
      name: '辣椒2',
      
      api: 'http://api.11bat.com/api.php/provide/vod/at/xml/',
    
    },
    'b0619031-953f-5e05-9d68-a621e8bc6514': {
      name: '天堂',
      
      api: 'http://bttcj.com/inc/sapi.php',
    
    },
    '免費AV線上看': {
      name: '免費AV線上看',
      
      api: 'https://legallet.org/api.php/provide/vod/?ac=list',
     
    },
    '美少女资源站': {
      name: '美少女资源站',
      
      api: 'https://www.msnii.com/api/xml.php',
     
    },
    '淫水机资源站': {
      name: '淫水机资源站',
      
      api: 'https://www.xrbsp.com/api/xml.php',
     
    },
    '香奶儿资源站': {
      name: '香奶儿资源站',
      
      api: 'https://www.gdlsp.com/api/xml.php',
     
    },
    '白嫖资源站': {
      name: '白嫖资源站',
      
      api: 'https://www.kxgav.com/api/xml.php',
     
    },
    '小湿妹资源站': {
      name: '小湿妹资源站',
      
      api: 'https://www.afasu.com/api/xml.php',
     
    },
    '黄AV资源站': {
      name: '黄AV资源站',
      
      api: 'https://www.pgxdy.com/api/xml.php',
     
    },
    '7000影视': {
      name: '7000影视',
      
      api: 'https://hd7000.com/api.php/provide/vod/?ac=list',
     
    },
    '色鸭资源': {
      name: '色鸭资源',
      
      api: 'https://api.seyavod.com/api.php/provide/vod/?ac=list',
      
    },
    '玉兔资源': {
      name: '玉兔资源',
      
      api: 'https://yutuzy3.com/api.php/provide/vod/?ac=list',
     
    },
    '老色逼资源站': {
      name: '老色逼资源站',
      
      api: 'https://apilsbzy1.com/api.php/provide/vod/?ac=list',
      
    },
    '羞涩高清': {
      name: '羞涩高清',
      
      api: 'https://xxhd.online//api.php/provide/vod/?ac=list',
     
    },
    '天美AV': {
      name: '天美AV',
      
      api: 'https://tmav.art/api.php/provide/vod/',
     
    },
    '青楼资源': {
      name: '青楼资源',
      
      api: 'https://qlzy.tv/api.php/provide/vod/?ac=list',
      
    },
    '色南国资源': {
      name: '色南国资源',
      
      api: 'https://api.sexnguon.com/api.php/provide/vod/?ac=list',
     
    },
    '极致资源': {
      name: '极致资源',
      
      api: 'https://jizhiapi.com/api.php/provide/vod/?ac=list  ',
     
    },
    '花魁资源': {
      name: '花魁资源',
      
      api: 'https://caiji.huakuiapi.com/inc/apijson_vod.php',
      
    },
    '博天堂': {
      name: '博天堂',
      
      api: 'http://bttcj.com/inc/sapi.php',
     
    },
    '好片资源': {
      name: '好片资源',
      
      api: 'https://haopianapi.com/api.php/provide/vod/?ac=list',
      
    },
    '黄色资源': {
      name: '黄色资源',
      
      api: 'http://hszy.vip/api.php/provide/vod/?ac=detail',
     
    },
    '开云资源': {
      name: '开云资源',
      
      api: 'https://kaiyunzy1.com/inc/apijson_vod.php',
     
    },
    '奥斯卡资源': {
      name: '奥斯卡资源',
      
      api: 'https://aosikazy.com/api.php/provide/vod/?ac=list',
      
    },
    '青楼资源': {
      name: '青楼资源',
      
      api: 'https://qlzy.tv/api.php/provide/vod/?ac=list',
      
    },
    '蛋蛋视频': {
      name: '蛋蛋视频',
      
      api: 'https://156.249.29.8/inc/apijson_vod.php',
     
    },
    '伊人资源': {
      name: '伊人资源',
      
      api: 'https://api.yirenziyuan.com/api.php/provide/vod/?ac=list',
      
    },
    '155资源': {
      name: '155资源',
      
      api: 'https://155api.com/api.php/provide/vod/',
     
    },
    '滴滴资源': {
      name: '滴滴资源',
      
      api: 'https://api.ddapi.cc/api.php/provide/vod/?ac=list',
     
    },
    '橘猫资源': {
      name: '橘猫资源',
      
      api: 'https://to.to-long.com/api.php/provide/vod/?ac=list',
      
    },
    '花色资源': {
      name: '花色资源',
      
      api: 'https://api.huasezy.xyz/api.php/provide/vod/?ac=list',
      
    },
    '蛋蛋视频': {
      name: '蛋蛋视频',
      
      api: 'http://156.249.29.8/inc/apijson_vod.php',
      
    },
    '雪豹资源': {
      name: '雪豹资源',
      
      api: 'https://api.xbapi.cc/api.php/provide/vod/?ac=list',
      
    },
    '好片资源': {
      name: '好片资源',
      
      api: 'https://haopianapi.com/api.php/provide/vod/?ac=list',
      
    },
    '奥斯卡资源': {
      name: '奥斯卡资源',
      
      api: 'https://aosikazy.com/api.php/provide/vod/?ac=list',
      
    },
    '花魁资源': {
      name: '花魁资源',
      
      api: 'https://caiji.huakuiapi.com/inc/apijson_vod.php',
      
    },
    '色色吧': {
      name: '色色吧',
      
      api: 'http://secj8.com/inc/sapi.php?ac=videolist',
     
    },
    '宝塔资源': {
      name: '宝塔资源',
      
      api: 'https://baotazy.com/api.php/provide/vod/',
     
    },
    '滴滴资源': {
      name: '滴滴资源',
      
      api: 'https://api.ddapi.cc/api.php/provide/vod/at/xml',
     
    },
    '蛋蛋视频': {
      name: '蛋蛋视频',
      
      api: 'https://156.249.29.8/inc/apijson_vod.php',
     
    },
    '草榴资源': {
      name: '草榴资源',
      
      api: 'https://www.caoliuzyw.com/api.php/provide/vod/at/json/',
     
    },
    '番号资源': {
      name: '番号资源',
      
      api: 'http://fhapi9.com/api.php/provide/vod/',
     
    },
    '葡萄资源': {
      name: '葡萄资源',
      
      api: 'https://putaozy19.com/inc/api.php',
     
    },
    '老鸭资源': {
      name: '老鸭资源',
      
      api: 'https://api.apilyzy.com/api.php/provide/vod/',
     
    },
    '咪咪资源': {
      name: '咪咪资源',
      
      api: 'http://www.caiji25.com/home/cjapi/p0as/mc10/vod/json',
     
    },
    '色色资源': {
      name: '色色资源',
      
      api: 'http://secj8.com/inc/sapi.php',
     
    },
    '色鸭资源': {
      name: '色鸭资源',
      
      api: 'https://api.seyavod.com/api.php/provide/vod/',
     
    },
    '天美AV': {
      name: '天美AV',
      
      api: 'https://tmav.art/api.php/provide/vod/',
     
    },
    'KOK资源': {
      name: 'KOK资源',
      
      api: 'https://api.vodkok2.com/api.php/provide/vod/',
     
    },
    'QQ传媒': {
      name: 'QQ传媒',
      api: 'https://qqcm.sbs/api.php/provide/vod/',
      
    },
   
    
};

// 数据源自动归类（2026-12-18）：成人源标记 adult=true，设置面板分普通/成人两组。
// 依据：源名称特征（🔞/三级/AV/番号等）+ 主流影视源白名单；混合源（主流源含伦理分类）保留普通组，由黄色内容过滤按分类拦截。
// 归类表见 docs/api-classification.md
const ADULT_API_KEYS = ["最大资源", "*AIvin", "KpgxdyE", "*富二代资源", "*番号资源", "*老鸭资源", "*美少女资源", "*淫水机资源", "*香奶儿资源", "*白嫖资源", "奶香m", "dadiapi.com", "155", "155专场", "奥斯卡", "探探", "辣椒专场", "葡萄", "森林", "森林专场", "*皇冠资源", "timizy", "玉兔专场", "chengren", "性南国", "*91麻豆", "pwd_91md", "*色猫资源", "*环亚资源", "*鲨鱼资源", "afasu", "*博天堂", "易看资源-伦理", "kkzy.me", "处女控", "*乐播", "*探探资源", "*大地资源", "*辣椒资源", "暴风", "csp_xml_ikun", "*狼少年", "*酷伦理", "*影库资源", "*奶茶资源", "*爱播资源", "*小湿妹资源", "*AVZY6888资源", "*秀色资源", "*色色资源", "*利来资源", "*佳丽资源", "*速度资源", "哥哥妹妹", "*速播资源", "*酷豆2", "*色屌丝资源", "*小姐姐资源", "*爱看资源", "*一本道资源", "*S", "*A", "*J", "*来", "*草榴视频", "*JAV名优", "环", "*麻豆视频", "*字幕在线", "*玖玖资源", "*天堂福利", "*字幕网", "*99资源", "*523资源", "*丝袜资源", "*乐鱼资源", "*草莓资源", "*色窝资源", "*淫窝资源", "*52AVAV", "*我要啪啪", "*AV集中淫", "*夜夜撸资源", "*大屌丝资源", "*咪咪资源", "*鲍鱼AV", "*精工厂资源", "*点点娱乐", "*大MM资源", "*黄瓜TV资源", "*快播盒子资源", "*大香蕉资源", "*日本AV在线", "*久久热在线", "*青青草视频", "*亚洲成人在线", "*久草资源", "葡萄资源", "探探资源", "KK资源网", "色猫资源", "乐播", "shayu", "色屌丝", "番号资源", "点点娱乐", "52AVAV", "小姐姐资源", "色窝资源", "大地", "老鸭", "花魁", "大MM资源", "精工厂资源", "656b916e-94fe-5b57-b300-80ccc1be1cea", "cee0fca9-1808-5017-9a69-0d9013f95b47", "b0684274-ce9e-5d4f-bf54-f61afbdaf49d", "70f4c18c-3276-50f1-adaa-85614f5441eb", "9d8974ba-ddfc-5e53-b008-29f37e5fc88b", "a93050f8-e282-521d-9c92-cdbbf5add205", "447fa6df-7552-5830-ab64-d45afbf39b42", "8a885bf6-666b-5bbf-8669-4c7f1ffb7a71", "a4d8e39c-5981-5c07-84f8-19ab9839e160", "ffc08730-71ad-56b8-a153-e2e563e6d64c", "f81ab05d-3269-5fb9-97bb-1597b00e0e02", "b8b48f6e-9e96-5619-96ba-d884ef9cb442", "f951be46-17fa-5f4f-9f41-ff25d21e8d74", "54658e47-58bb-5221-bec2-82b8a3be2ec4", "cfa8e308-0120-5e43-a937-eebb76f99626", "34cd623c-0b62-5426-a653-9c1db4a850e8", "Osu3dV", "0e3d48dd-9a80-57d5-800d-148b13983386", "37f548f0-4a9d-5da4-b3de-87552f2eb8d0", "07b96ce7-0791-5f19-9321-ba6085145eef", "4eef8bc4-71f8-54fa-bffd-d1d3d9e77dce", "f881d19e-9433-56d4-9c06-4a842b280877", "b6b384a4-43d1-5937-babe-c7af2ea5e21b", "20a58291-0246-5461-97b6-b080245200dd", "2286c2fd-8e65-52d2-9a7a-f21ec0cae006", "b0619031-953f-5e05-9d68-a621e8bc6514", "免費AV線上看", "美少女资源站", "淫水机资源站", "香奶儿资源站", "白嫖资源站", "小湿妹资源站", "黄AV资源站", "色鸭资源", "玉兔资源", "老色逼资源站", "羞涩高清", "天美AV", "青楼资源", "色南国资源", "极致资源", "花魁资源", "博天堂", "好片资源", "黄色资源", "开云资源", "奥斯卡资源", "蛋蛋视频", "伊人资源", "155资源", "滴滴资源", "橘猫资源", "花色资源", "雪豹资源", "色色吧", "宝塔资源", "草榴资源", "老鸭资源", "咪咪资源", "色色资源", "KOK资源", "QQ传媒"];
ADULT_API_KEYS.forEach(function (k) { if (API_SITES[k]) API_SITES[k].adult = true; });
//ARCHIVE https://telegra.ph/APIs-08-12

// 定义合并方法
function extendAPISites(newSites) {
    Object.assign(API_SITES, newSites);
}

// 暴露到全局
window.API_SITES = API_SITES;
window.extendAPISites = extendAPISites;


// 添加聚合搜索的配置选项
const AGGREGATED_SEARCH_CONFIG = {
    enabled: true,             // 是否启用聚合搜索
    timeout: 8000,            // 单个源超时时间（毫秒）
    maxResults: 10000,          // 最大结果数量
    parallelRequests: true,   // 是否并行请求所有源
    showSourceBadges: true    // 是否显示来源徽章
};

// 抽象API请求配置
const API_CONFIG = {
    search: {
        // 只拼接参数部分，不再包含 /api.php/provide/vod/
        path: '?ac=videolist&wd=',
        pagePath: '?ac=videolist&wd={query}&pg={page}',
        maxPages: 4, // 每批抓取页数：首批 4 页，结果页"加载更多"每次再续抓 4 页（见 search.js）
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            'Accept': 'application/json'
        }
    },
    detail: {
        // 只拼接参数部分
        path: '?ac=videolist&ids=',
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            'Accept': 'application/json'
        }
    }
};

// 优化后的正则表达式模式
const M3U8_PATTERN = /\$https?:\/\/[^"'\s]+?\.m3u8/g;

// 添加自定义播放器URL
const CUSTOM_PLAYER_URL = 'player.html'; // 使用相对路径引用本地player.html

// 增加视频播放相关配置
const PLAYER_CONFIG = {
    autoplay: true,
    allowFullscreen: true,
    width: '100%',
    height: '600',
    timeout: 15000,  // 播放器加载超时时间
    filterAds: true,  // 是否启用广告过滤
    autoPlayNext: true,  // 默认启用自动连播功能
    adFilteringEnabled: true, // 默认开启分片广告过滤
    adFilteringStorage: 'adFilteringEnabled' // 存储广告过滤设置的键名
};

// 增加错误信息本地化
const ERROR_MESSAGES = {
    NETWORK_ERROR: '网络连接错误，请检查网络设置',
    TIMEOUT_ERROR: '请求超时，服务器响应时间过长',
    API_ERROR: 'API接口返回错误，请尝试更换数据源',
    PLAYER_ERROR: '播放器加载失败，请尝试其他视频源',
    UNKNOWN_ERROR: '发生未知错误，请刷新页面重试'
};

// 添加进一步安全设置
const SECURITY_CONFIG = {
    enableXSSProtection: true,  // 是否启用XSS保护
    sanitizeUrls: true,         // 是否清理URL
    maxQueryLength: 100,        // 最大搜索长度
    // allowedApiDomains 不再需要，因为所有请求都通过内部代理
};

// 添加多个自定义API源的配置
const CUSTOM_API_CONFIG = {
    separator: ',',           // 分隔符
    maxSources: 5,            // 最大允许的自定义源数量
    testTimeout: 5000,        // 测试超时时间(毫秒)
    namePrefix: 'Custom-',    // 自定义源名称前缀
    validateUrl: true,        // 验证URL格式
    cacheResults: true,       // 缓存测试结果
    cacheExpiry: 5184000000,  // 缓存过期时间(2个月)
    adultPropName: 'isAdult' // 用于标记成人内容的属性名
};

// 隐藏内置黄色采集站API的变量
const HIDE_BUILTIN_ADULT_APIS = false;

// ===== 订阅源合并（sandrass 采集源订阅）=====
// 订阅格式：{ sources: [{ name, url, isAdult }] }，无 id/detail 字段；
// 本站 API_SITES 是 { id: { name, api, detail?, adult? } }，selectedAPIs/默认源/
// 豆瓣 dbzy 都按 id 引用，且写死列表（200 个，含 176 个成人源）远多于订阅
// （41 个）。因此不做全量替换，只做安全合并：
//   - 按 URL 或名称匹配到写死源：更新其 api 地址（订阅维护较新），成人标记只加不减；
//   - 未匹配到的订阅源：以 sub_<url哈希> 为稳定 id 新增（默认未勾选，成人源默认隐藏）；
//   - 写死源永不删除，订阅拉取失败时完全回退到写死列表。
// 订阅站未返回 CORS 头，跨域直连会被浏览器拦截，故优先走站内 /proxy/（带鉴权），
// 失败再尝试直连。异步加载不阻塞初始化：app.js 先用写死列表渲染，合并完成后再
// 调用其全局渲染函数刷新复选框（app.js 不改动；播放页无此函数时自动跳过）。
const SUBSCRIPTION_SOURCES_URL = 'https://sandrazlwp.pages.dev/raw/Libretv/sandrass-sources.json';

function subscriptionSourceId(url) {
    let hash = 5381;
    for (let i = 0; i < url.length; i++) {
        hash = ((hash << 5) + hash + url.charCodeAt(i)) >>> 0;
    }
    return 'sub_' + hash.toString(36);
}

function mergeSubscriptionSources(sources) {
    if (!Array.isArray(sources)) return { added: 0, updated: 0 };
    const normalizeUrl = (u) => u.replace(/\/+$/, '').toLowerCase();
    const keyByUrl = {};
    const keyByName = {};
    Object.keys(API_SITES).forEach(key => {
        keyByUrl[normalizeUrl(API_SITES[key].api)] = key;
        if (!keyByName[API_SITES[key].name]) keyByName[API_SITES[key].name] = key;
    });
    let added = 0, updated = 0;
    sources.slice(0, 500).forEach(src => {
        if (!src || typeof src.name !== 'string' || typeof src.url !== 'string') return;
        const name = src.name.trim();
        const url = src.url.trim();
        if (!name || !/^https?:\/\//i.test(url)) return;
        const existingKey = keyByUrl[normalizeUrl(url)] || keyByName[name];
        if (existingKey) {
            const site = API_SITES[existingKey];
            if (normalizeUrl(site.api) !== normalizeUrl(url) || (src.isAdult && !site.adult)) {
                site.api = url;
                if (src.isAdult) site.adult = true; // 成人标记只加不减，避免误放行
                updated++;
            }
            keyByUrl[normalizeUrl(url)] = existingKey;
        } else {
            let id = subscriptionSourceId(url);
            if (API_SITES[id] && normalizeUrl(API_SITES[id].api) !== normalizeUrl(url)) {
                id = id + '_' + subscriptionSourceId(name); // 哈希碰撞时退避
            }
            if (!API_SITES[id]) {
                API_SITES[id] = { name, api: url, ...(src.isAdult ? { adult: true } : {}) };
                keyByUrl[normalizeUrl(url)] = id;
                keyByName[name] = id;
                added++;
            }
        }
    });
    return { added, updated };
}

async function loadSubscriptionSources() {
    const fetchJson = async (requestUrl) => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch(requestUrl, { signal: controller.signal });
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return await response.json();
        } finally {
            clearTimeout(timeoutId);
        }
    };
    let data = null;
    try {
        const proxiedUrl = window.ProxyAuth?.addAuthToProxyUrl
            ? await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(SUBSCRIPTION_SOURCES_URL))
            : PROXY_URL + encodeURIComponent(SUBSCRIPTION_SOURCES_URL);
        data = await fetchJson(proxiedUrl);
    } catch (e) {
        try {
            data = await fetchJson(SUBSCRIPTION_SOURCES_URL);
        } catch (e2) {
            console.warn('订阅源加载失败，使用写死源列表:', e2);
            return null;
        }
    }
    const result = mergeSubscriptionSources(data && data.sources);
    window.__subscriptionSources = { ...result, total: Object.keys(API_SITES).length };
    // 合并后刷新设置面板（app.js 的全局函数；播放页不存在则跳过）。
    // selectedAPIs 不受影响：新增源默认未勾选，已选源 id 不变。
    if (typeof initAPICheckboxes === 'function' && document.getElementById('apiCheckboxes')) {
        initAPICheckboxes();
        if (typeof applyAdultVisibility === 'function') applyAdultVisibility();
        if (typeof updateSelectedApiCount === 'function') updateSelectedApiCount();
    }
    return result;
}

// 等 DOMContentLoaded 再拉取：此时 proxy-auth.js/app.js 已执行，鉴权与渲染函数可用；
// app.js 的初始化监听先注册、先用写死列表渲染，本合并随后刷新，不阻塞首屏。
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => { loadSubscriptionSources(); });
    } else {
        loadSubscriptionSources();
    }
}

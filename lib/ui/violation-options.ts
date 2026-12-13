/** User-supplied Shenzhen reporting shortlist, 2026-09-21. Not a legal ruling. */
export const violationSource =
  'https://trafficviolation.yuezhengwl.com/html/jtwfdmcx.html';
export const officialViolationSource =
  'https://www.jiangyong.gov.cn/jygaj/0300/202203/0a731835d3344d45ac944fce28ef36e2.shtml';
export const violationOptions = [
  ['81001', '变更车道不按规定使用转向灯'],
  ['80315', '占用黄方格超过15秒'],
  ['80760', '驾驶人抛洒垃圾'],
  ['80770', '乘车人抛洒垃圾'],
  ['8314D', '其他妨碍安全驾驶（抽烟有位移）'],
  ['8314C', '手持电话妨碍安全驾驶'],
  ['8001C或8001D', '进入导向车道不按导向行驶'],
  ['8003C或8003D', '未交替通行'],
  ['1363', '借用对向车道加塞'],
  ['1373', '逆向行驶'],
  ['81030', '机动车占用导流线行驶'],
  ['81031', '跨越、骑轧道路中心黄色实线'],
  ['86371', '占用应急车道行驶'],
  ['8008F或8008G', '占用路肩行驶'],
  ['1117', '违反禁止标线（压实线）'],
  ['86360', '闯红灯'],
  ['80106', '一次变更到不相邻车道'],
  ['80314', '占用非机动车道或公交车道行驶'],
  ['8308A或8308D', '未礼让行人'],
  ['', '不系安全带（代码待核对）'],
  ['3028', '乘坐人员将身体伸出窗外'],
  // National codes; Shenzhen monetary penalties depend on the actual road/parking circumstances.
  ['49010', '驾驶机动车在高速公路行车道上违法停车'],
  ['49020', '驾驶机动车非紧急情况下在高速公路应急车道上停车'],
  // Shenzhen parking branch supplied by the user on 2026-10-05; separate from driving code 86371.
  [
    '89370',
    '非紧急占用应急车道、路肩、紧急停靠带违法停车（一年内两次以下，含两次）',
  ],
].map(([code, name]) => ({
  code,
  name,
  label: code ? `${code} · ${name}` : name,
}));

/** User-provided lookup result; keep the precise branch alongside the concise picker label. */
export const violationReferenceDetails: Readonly<
  Record<
    string,
    {
      behavior: string;
      basis: string;
      points: number;
      fineYuan: number;
    }
  >
> = {
  '89370': {
    behavior:
      '驾驶机动车在高速公路、城市快速干道非紧急情况占用应急车道、路肩、紧急停靠带行驶的（属违法停车情形，一年内有《深圳经济特区道路交通安全违法行为处罚条例》第二十一条第一款、第二款所列违法行为两次以下的，含两次）',
    basis:
      '《深圳经济特区道路交通安全违法行为处罚条例》第二十一条第二款第二项、第三款',
    points: 9,
    fineYuan: 3000,
  },
};

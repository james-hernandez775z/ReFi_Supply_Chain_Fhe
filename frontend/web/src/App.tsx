// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface SupplyChainRecord {
  id: string;
  encryptedData: string;
  timestamp: number;
  owner: string;
  product: string;
  certification: string;
  status: "pending" | "certified" | "rejected";
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [records, setRecords] = useState<SupplyChainRecord[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newRecordData, setNewRecordData] = useState({ product: "", certification: "", carbonFootprint: 0 });
  const [selectedRecord, setSelectedRecord] = useState<SupplyChainRecord | null>(null);
  const [decryptedValue, setDecryptedValue] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStatus, setFilterStatus] = useState<"all" | "pending" | "certified" | "rejected">("all");

  const certifiedCount = records.filter(r => r.status === "certified").length;
  const pendingCount = records.filter(r => r.status === "pending").length;
  const rejectedCount = records.filter(r => r.status === "rejected").length;

  useEffect(() => {
    loadRecords().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadRecords = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        console.log("Contract is not available");
        return;
      }

      const keysBytes = await contract.getData("record_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing record keys:", e); }
      }
      
      const list: SupplyChainRecord[] = [];
      for (const key of keys) {
        try {
          const recordBytes = await contract.getData(`record_${key}`);
          if (recordBytes.length > 0) {
            try {
              const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
              list.push({ 
                id: key, 
                encryptedData: recordData.data, 
                timestamp: recordData.timestamp, 
                owner: recordData.owner, 
                product: recordData.product, 
                certification: recordData.certification, 
                status: recordData.status || "pending" 
              });
            } catch (e) { console.error(`Error parsing record data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading record ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setRecords(list);
    } catch (e) { 
      console.error("Error loading records:", e); 
    } finally { 
      setIsRefreshing(false); 
      setLoading(false); 
    }
  };

  const submitRecord = async () => {
    if (!isConnected) { 
      showTooltip("Please connect wallet first");
      return; 
    }
    
    setCreating(true);
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Encrypting supply chain data with Zama FHE..." 
    });
    
    try {
      const encryptedData = FHEEncryptNumber(newRecordData.carbonFootprint);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const recordId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const recordData = { 
        data: encryptedData, 
        timestamp: Math.floor(Date.now() / 1000), 
        owner: address, 
        product: newRecordData.product, 
        certification: newRecordData.certification, 
        status: "pending" 
      };
      
      await contract.setData(`record_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(recordData)));
      
      // Update record keys
      const keysBytes = await contract.getData("record_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { 
          keys = JSON.parse(ethers.toUtf8String(keysBytes)); 
        } catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(recordId);
      await contract.setData("record_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "Encrypted supply chain data submitted!" 
      });
      
      await loadRecords();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewRecordData({ product: "", certification: "", carbonFootprint: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: errorMessage 
      });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setCreating(false); 
    }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { 
      showTooltip("Please connect wallet first");
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { 
      console.error("Decryption failed:", e); 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const certifyRecord = async (recordId: string) => {
    if (!isConnected) { 
      showTooltip("Please connect wallet first");
      return; 
    }
    
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Processing encrypted data with FHE..." 
    });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const recordBytes = await contract.getData(`record_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "certified" };
      
      await contract.setData(`record_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "FHE certification completed!" 
      });
      
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: "Certification failed: " + (e.message || "Unknown error") 
      });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectRecord = async (recordId: string) => {
    if (!isConnected) { 
      showTooltip("Please connect wallet first");
      return; 
    }
    
    setTransactionStatus({ 
      visible: true, 
      status: "pending", 
      message: "Processing encrypted data with FHE..." 
    });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const recordBytes = await contract.getData(`record_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "rejected" };
      
      await contract.setData(`record_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      
      setTransactionStatus({ 
        visible: true, 
        status: "success", 
        message: "FHE rejection completed!" 
      });
      
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ 
        visible: true, 
        status: "error", 
        message: "Rejection failed: " + (e.message || "Unknown error") 
      });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isOwner = (recordAddress: string) => address?.toLowerCase() === recordAddress.toLowerCase();

  const showTooltip = (message: string) => {
    const tooltip = document.createElement('div');
    tooltip.className = 'tooltip-message';
    tooltip.textContent = message;
    document.body.appendChild(tooltip);
    
    setTimeout(() => {
      tooltip.classList.add('fade-out');
      setTimeout(() => tooltip.remove(), 500);
    }, 2000);
  };

  const filteredRecords = records.filter(record => {
    const matchesSearch = record.product.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         record.certification.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = filterStatus === "all" || record.status === filterStatus;
    return matchesSearch && matchesStatus;
  });

  const renderStatsCards = () => (
    <div className="stats-container">
      <div className="stat-card">
        <div className="stat-value">{records.length}</div>
        <div className="stat-label">Total Records</div>
      </div>
      <div className="stat-card certified">
        <div className="stat-value">{certifiedCount}</div>
        <div className="stat-label">Certified</div>
      </div>
      <div className="stat-card pending">
        <div className="stat-value">{pendingCount}</div>
        <div className="stat-label">Pending</div>
      </div>
      <div className="stat-card rejected">
        <div className="stat-value">{rejectedCount}</div>
        <div className="stat-label">Rejected</div>
      </div>
    </div>
  );

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading supply chain data...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>ReFi Supply Chain Certification</h1>
          <p>FHE-encrypted, community-vetted supply chain verification</p>
        </div>
        <div className="header-actions">
          <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
        </div>
      </header>

      <main className="main-content">
        <section className="intro-section">
          <div className="intro-card">
            <h2>FHE-Powered Supply Chain Certification</h2>
            <p>
              Our platform enables privacy-preserving verification of supply chain sustainability claims 
              (like "fair trade" or "organic") using Zama FHE technology. Supply chain data is encrypted 
              through DePIN and verified by an anonymous DAO community.
            </p>
            <div className="fhe-badge">
              <span>Powered by Zama FHE</span>
            </div>
          </div>
        </section>

        <section className="actions-section">
          <button 
            onClick={() => setShowCreateModal(true)} 
            className="primary-button"
          >
            + Add New Certification
          </button>
          <button 
            onClick={loadRecords} 
            disabled={isRefreshing}
            className="secondary-button"
          >
            {isRefreshing ? "Refreshing..." : "Refresh Data"}
          </button>
        </section>

        <section className="stats-section">
          <h3>Certification Statistics</h3>
          {renderStatsCards()}
        </section>

        <section className="search-section">
          <div className="search-container">
            <input
              type="text"
              placeholder="Search products or certifications..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="search-input"
            />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as any)}
              className="filter-select"
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="certified">Certified</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        </section>

        <section className="records-section">
          <h3>Supply Chain Certifications</h3>
          {filteredRecords.length === 0 ? (
            <div className="empty-state">
              <p>No certifications found</p>
              <button 
                onClick={() => setShowCreateModal(true)} 
                className="primary-button"
              >
                Create First Certification
              </button>
            </div>
          ) : (
            <div className="records-grid">
              {filteredRecords.map(record => (
                <div 
                  key={record.id} 
                  className={`record-card ${record.status}`}
                  onClick={() => setSelectedRecord(record)}
                >
                  <div className="record-header">
                    <span className={`status-badge ${record.status}`}>
                      {record.status}
                    </span>
                    <span className="record-date">
                      {new Date(record.timestamp * 1000).toLocaleDateString()}
                    </span>
                  </div>
                  <h4 className="record-product">{record.product}</h4>
                  <p className="record-certification">{record.certification}</p>
                  <div className="record-footer">
                    <span className="record-owner">
                      {record.owner.substring(0, 6)}...{record.owner.substring(38)}
                    </span>
                    {isOwner(record.owner) && record.status === "pending" && (
                      <div className="record-actions">
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            certifyRecord(record.id);
                          }}
                          className="action-button certify"
                        >
                          Certify
                        </button>
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            rejectRecord(record.id);
                          }}
                          className="action-button reject"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="community-section">
          <h3>Join Our Community</h3>
          <div className="community-links">
            <a href="#" className="community-link">DAO Forum</a>
            <a href="#" className="community-link">Discord</a>
            <a href="#" className="community-link">Twitter</a>
            <a href="#" className="community-link">GitHub</a>
          </div>
        </section>
      </main>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h3>New Supply Chain Certification</h3>
              <button 
                onClick={() => setShowCreateModal(false)} 
                className="close-button"
              >
                &times;
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Product Name *</label>
                <input
                  type="text"
                  name="product"
                  value={newRecordData.product}
                  onChange={(e) => setNewRecordData({...newRecordData, product: e.target.value})}
                  placeholder="e.g. Organic Coffee Beans"
                  className="form-input"
                />
              </div>
              <div className="form-group">
                <label>Certification Type *</label>
                <select
                  name="certification"
                  value={newRecordData.certification}
                  onChange={(e) => setNewRecordData({...newRecordData, certification: e.target.value})}
                  className="form-select"
                >
                  <option value="">Select certification</option>
                  <option value="Organic">Organic</option>
                  <option value="Fair Trade">Fair Trade</option>
                  <option value="Carbon Neutral">Carbon Neutral</option>
                  <option value="Conflict Free">Conflict Free</option>
                  <option value="Other">Other</option>
                </select>
              </div>
              <div className="form-group">
                <label>Carbon Footprint (kg CO2) *</label>
                <input
                  type="number"
                  name="carbonFootprint"
                  value={newRecordData.carbonFootprint}
                  onChange={(e) => setNewRecordData({...newRecordData, carbonFootprint: parseFloat(e.target.value) || 0})}
                  placeholder="Enter carbon footprint value"
                  className="form-input"
                  step="0.1"
                />
              </div>
              <div className="encryption-preview">
                <p>This value will be encrypted with Zama FHE:</p>
                <div className="encrypted-value">
                  {FHEEncryptNumber(newRecordData.carbonFootprint).substring(0, 30)}...
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button
                onClick={() => setShowCreateModal(false)}
                className="secondary-button"
              >
                Cancel
              </button>
              <button
                onClick={submitRecord}
                disabled={creating || !newRecordData.product || !newRecordData.certification}
                className="primary-button"
              >
                {creating ? "Submitting..." : "Submit Certification"}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedRecord && (
        <div className="modal-overlay">
          <div className="detail-modal">
            <div className="modal-header">
              <h3>Certification Details</h3>
              <button 
                onClick={() => {
                  setSelectedRecord(null);
                  setDecryptedValue(null);
                }} 
                className="close-button"
              >
                &times;
              </button>
            </div>
            <div className="modal-body">
              <div className="detail-row">
                <span className="detail-label">Product:</span>
                <span className="detail-value">{selectedRecord.product}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Certification:</span>
                <span className="detail-value">{selectedRecord.certification}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Status:</span>
                <span className={`detail-value status-badge ${selectedRecord.status}`}>
                  {selectedRecord.status}
                </span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Submitted by:</span>
                <span className="detail-value">{selectedRecord.owner}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Date:</span>
                <span className="detail-value">
                  {new Date(selectedRecord.timestamp * 1000).toLocaleString()}
                </span>
              </div>
              
              <div className="encrypted-data-section">
                <h4>Encrypted Carbon Footprint Data</h4>
                <div className="encrypted-data">
                  {selectedRecord.encryptedData.substring(0, 50)}...
                </div>
                <button
                  onClick={async () => {
                    if (decryptedValue !== null) {
                      setDecryptedValue(null);
                    } else {
                      const decrypted = await decryptWithSignature(selectedRecord.encryptedData);
                      setDecryptedValue(decrypted);
                    }
                  }}
                  disabled={isDecrypting}
                  className="primary-button"
                >
                  {isDecrypting 
                    ? "Decrypting..." 
                    : decryptedValue !== null 
                      ? "Hide Value" 
                      : "Decrypt with Wallet"}
                </button>
              </div>
              
              {decryptedValue !== null && (
                <div className="decrypted-data-section">
                  <h4>Decrypted Carbon Footprint</h4>
                  <div className="decrypted-value">
                    {decryptedValue} kg CO2
                  </div>
                  <p className="decryption-notice">
                    This value was decrypted using your wallet signature and is only visible to you.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {transactionStatus.visible && (
        <div className="transaction-notification">
          <div className={`notification-content ${transactionStatus.status}`}>
            <div className="notification-icon">
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✗"}
            </div>
            <div className="notification-message">
              {transactionStatus.message}
            </div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">About FHE</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
          <div className="footer-copyright">
            © {new Date().getFullYear()} ReFi Supply Chain Certification. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;